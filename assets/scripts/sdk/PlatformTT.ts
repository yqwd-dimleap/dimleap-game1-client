import { MiniGamePlatform, PlatformLoginError, SidebarPlatform } from './Platform';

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

export class PlatformTT extends MiniGamePlatform implements SidebarPlatform {
    readonly kind = 'tt' as const;

    /** Douyin only returns a non-anonymous code after its login consent flow. */
    override login(): Promise<{ code: string }> { return super.login({ force: true }); }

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
