import { MiniGamePlatform, PlatformLoginError, RewardedAdPlatform, RewardedVideoAd, SidebarPlatform } from './Platform';

const SIDEBAR_SCENE = 'sidebar';
const SIDEBAR_RETURN_TIMEOUT_MS = 10 * 60 * 1000;

function sidebarFailure(error: unknown, action: 'check' | 'open'): PlatformLoginError {
    const message = (error as { errMsg?: unknown })?.errMsg;
    const detail = typeof message === 'string' ? message : '';
    if (/unsupport|not\s*support|不支持/i.test(detail)) {
        return new PlatformLoginError('SIDEBAR_UNSUPPORTED', '当前抖音版本不支持侧边栏');
    }
    return new PlatformLoginError(
        action === 'check' ? 'SIDEBAR_CHECK_FAILED' : 'SIDEBAR_OPEN_FAILED',
        action === 'check' ? '抖音侧边栏检查失败，请升级抖音后重试' : '进入抖音侧边栏失败，请重试',
    );
}

export class PlatformTT extends MiniGamePlatform implements SidebarPlatform, RewardedAdPlatform {
    readonly kind = 'tt' as const;
    private readonly rewardedAds = new Map<string, RewardedVideoAd>();

    /** Douyin only returns a non-anonymous code after its login consent flow. */
    override login(): Promise<{ code: string }> { return super.login({ force: true }); }

    showRewardedAd(adUnitId: string): Promise<boolean> {
        if (!adUnitId.trim()) return Promise.reject(new PlatformLoginError(
            'REWARDED_AD_NOT_CONFIGURED',
            '抖音激励广告位尚未配置',
        ));
        if (!this.host.createRewardedVideoAd) return Promise.reject(new PlatformLoginError(
            'REWARDED_AD_UNSUPPORTED',
            '当前抖音版本不支持激励视频广告',
        ));
        let ad = this.rewardedAds.get(adUnitId);
        if (!ad) {
            ad = this.host.createRewardedVideoAd({ adUnitId });
            this.rewardedAds.set(adUnitId, ad);
        }
        return new Promise<boolean>((resolve, reject) => {
            let settled = false;
            const finish = (callback: () => void): void => {
                if (settled) return;
                settled = true;
                ad!.offClose?.(onClose);
                ad!.offError?.(onError);
                callback();
            };
            const onClose = (result?: { isEnded?: boolean }): void => {
                finish(() => resolve(result === undefined || result.isEnded === true));
            };
            const onError = (error: unknown): void => {
                finish(() => reject(new PlatformLoginError(
                    'REWARDED_AD_PLAYBACK_FAILED',
                    `激励视频播放失败：${String((error as { errMsg?: unknown })?.errMsg ?? error)}`,
                )));
            };
            ad!.onClose(onClose);
            ad!.onError?.(onError);
            const present = async (): Promise<void> => {
                if (ad!.load) {
                    try {
                        await ad!.load();
                    } catch {
                        // Some SDK versions can still reuse a cached creative after load fails.
                    }
                }
                await ad!.show();
            };
            void present().catch(error => finish(() => reject(new PlatformLoginError(
                'REWARDED_AD_SHOW_FAILED',
                `激励视频暂时无法播放：${String((error as { errMsg?: unknown })?.errMsg ?? error)}`,
            ))));
        });
    }

    async openSidebar(): Promise<void> {
        const host = this.host;
        if (!host.navigateToScene || !host.onShow) {
            throw new PlatformLoginError('SIDEBAR_UNSUPPORTED', '当前抖音版本不支持侧边栏');
        }
        if (host.checkScene) {
            const supported = await new Promise<boolean>((resolve, reject) => {
                try {
                    host.checkScene!({
                        scene: SIDEBAR_SCENE,
                        success: result => resolve(result.isExist),
                        fail: error => reject(sidebarFailure(error, 'check')),
                    });
                } catch (error) {
                    reject(sidebarFailure(error, 'check'));
                }
            });
            if (!supported) throw new PlatformLoginError('SIDEBAR_UNAVAILABLE', '当前设备没有可用的抖音侧边栏入口');
        }

        await new Promise<void>((resolve, reject) => {
            let settled = false;
            let launched = false;
            const finish = (callback: () => void): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                host.offShow?.(onShow);
                callback();
            };
            const fail = (error: unknown): void => finish(() => reject(sidebarFailure(error, 'open')));
            const onShow = (): void => {
                if (launched) finish(resolve);
            };
            const timer = setTimeout(() => finish(() => reject(new PlatformLoginError(
                'SIDEBAR_RETURN_TIMEOUT',
                '等待抖音侧边栏返回超时，请重试',
            ))), SIDEBAR_RETURN_TIMEOUT_MS);
            host.onShow!(onShow);
            try {
                host.navigateToScene!({
                    scene: SIDEBAR_SCENE,
                    success: () => { launched = true; },
                    fail,
                });
            } catch (error) {
                fail(error);
            }
        });
    }
}
