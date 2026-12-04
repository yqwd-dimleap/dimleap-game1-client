import type { AppConfig } from '../core/Config';
import { CLIENT_VERSION } from '../model/config/BuildInfo';

interface GravitySdkConfig {
    accessToken: string;
    clientId: string;
    name: string;
    isChina: boolean;
    enableLog: boolean;
}

interface GravityInitializeOptions {
    name: string;
    version: number;
    openid: string;
    enable_sync_attribution: boolean;
    user_properties: Record<string, unknown>;
}

interface GravitySdk {
    setupAndStart(): void;
    initialize(options: GravityInitializeOptions): Promise<unknown>;
    registerEvent(): void;
    track(eventName: string, properties: Record<string, unknown>): void;
    flush(): void;
}

type GravitySdkConstructor = new (config: GravitySdkConfig) => GravitySdk;

declare const GameGlobal: {
    FZLoadGravityEngine?: () => GravitySdkConstructor;
};

export interface GravityStartOptions {
    platform: string;
    openid: string;
    name: string;
    isNewUser: boolean;
    config: AppConfig;
}

function numericVersion(version: string): number {
    const core = version.split('-', 1)[0].split('.').slice(0, 3).map(Number);
    return core.reduce((value, part) => value * 1000 + (Number.isFinite(part) ? part : 0), 0);
}

/**
 * Dynamic Douyin-only bridge to Gravity Engine.
 *
 * The SDK bundle is copied by the bytedance-mini-game build template and is never
 * loaded in browser preview, WeChat, or editor. Business login remains owned by
 * the self-hosted backend; only its verified user openid is passed as clientId.
 */
export class GravityManager {
    static readonly instance = new GravityManager();

    private sdk: GravitySdk | null = null;
    private initializing?: Promise<void>;
    private started = false;
    private ready = false;
    private clientId = '';
    private registrationPending = false;
    private registered = false;
    private pendingEvents: Array<{ name: string; properties: Record<string, unknown> }> = [];

    start(options: GravityStartOptions): void {
        const gravity = options.config.gravity;
        if (options.platform !== 'tt' || gravity?.enabled !== true || this.started || this.initializing) return;

        const openid = options.openid?.trim() ?? '';
        const accessToken = gravity.accessToken.trim();
        if (!openid) {
            console.warn('[Gravity] 服务端未返回抖音 openid，已跳过统计初始化');
            return;
        }
        if (!accessToken) {
            console.warn('[Gravity] app.json 中未配置 Gravity accessToken');
            return;
        }

        let Constructor: GravitySdkConstructor | undefined;
        try {
            Constructor = typeof GameGlobal === 'undefined' ? undefined : GameGlobal.FZLoadGravityEngine?.();
        } catch (error) {
            console.warn('[Gravity] 抖音 SDK 文件加载失败，游戏继续运行', error);
        }
        if (!Constructor) {
            console.warn('[Gravity] 未找到抖音 Gravity SDK，请使用最新抖音构建模板重新构建');
            return;
        }

        try {
            this.clientId = openid;
            this.registrationPending = options.isNewUser;
            this.sdk = new Constructor({
                accessToken,
                clientId: openid,
                name: 'ge',
                isChina: true,
                enableLog: false,
            });
            this.sdk.setupAndStart();
            this.started = true;
        } catch (error) {
            this.sdk = null;
            console.warn('[Gravity] SDK 启动失败，游戏继续运行', error);
            return;
        }

        const displayName = options.name?.trim() || openid;
        this.initializing = this.initialize(displayName).then(
            () => { this.initializing = undefined; },
            error => {
                this.initializing = undefined;
                console.warn('[Gravity] 初始化流程异常，游戏继续运行', error);
            },
        );
    }

    reportRegister(): void {
        if (!this.started) return;
        this.registrationPending = true;
        this.flushPending();
    }

    track(eventName: string, properties: Record<string, unknown> = {}): void {
        if (!this.started || !eventName) return;
        if (this.pendingEvents.length >= 100) {
            console.warn('[Gravity] 待上报事件已达上限，丢弃新事件');
            return;
        }
        this.pendingEvents.push({ name: eventName, properties: { ...properties } });
        this.flushPending();
    }

    reportRewardedAd(adUnitId: string): void {
        this.track('$AdShow', {
            $ad_type: 'reward',
            $ad_unit_id: adUnitId,
            $adn_type: 'douyin',
        });
    }

    reportWheelSpin(mode: 'free' | 'paid'): void {
        this.track('WheelSpin', {
            ad_draw_count: mode === 'free' ? 1 : 0,
            coin_draw_count: mode === 'paid' ? 1 : 0,
        });
    }

    reportBattleGain(victory: boolean, gain: 'normal' | 'double'): void {
        this.track(victory ? 'BattleVictory' : 'Battlelose', {
            normal_gain_count: gain === 'normal' ? 1 : 0,
            double_gain_count: gain === 'double' ? 1 : 0,
        });
    }

    private async initialize(name: string): Promise<void> {
        const sdk = this.sdk;
        if (!sdk) return;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                await sdk.initialize({
                    name,
                    version: numericVersion(CLIENT_VERSION),
                    openid: this.clientId,
                    enable_sync_attribution: false,
                    user_properties: {},
                });
                this.ready = true;
                console.info('[Gravity] 初始化成功');
                this.flushPending();
                return;
            } catch (error) {
                console.warn(`[Gravity] 初始化失败（${attempt + 1}/3）`, error);
                if (attempt < 2) await new Promise<void>(resolve => setTimeout(resolve, 2000));
            }
        }
    }

    private flushPending(): void {
        if (!this.ready || !this.sdk) return;
        try {
            if (this.registrationPending && !this.registered) {
                this.sdk.registerEvent();
                this.registered = true;
                this.registrationPending = false;
                console.info('[Gravity] 业务注册事件已上报');
            }
            while (this.pendingEvents.length) {
                const event = this.pendingEvents[0];
                this.sdk.track(event.name, event.properties);
                this.pendingEvents.shift();
            }
            this.sdk.flush();
        } catch (error) {
            // Keep unsent events queued so a later SDK call can retry them.
            console.warn('[Gravity] 事件上报失败，事件保留待重试', error);
        }
    }
}
