export type PlatformKind = 'web' | 'wx' | 'tt';
export interface HttpOptions {
    method: 'GET' | 'POST' | 'PUT' | 'PATCH';
    body?: unknown;
    headers?: Record<string, string>;
    timeoutMs?: number;
}
export interface PlatformLoginOptions {
    /** Ask the mini-game host to show its account authorization flow when needed. */
    force?: boolean;
}
export class PlatformRequestError extends Error {
    constructor(readonly statusCode: number, readonly response: unknown) {
        super(`HTTP ${statusCode}`);
        this.name = 'PlatformRequestError';
    }
}
export class PlatformLoginError extends Error {
    constructor(readonly code: string, message: string) {
        super(message);
        this.name = 'PlatformLoginError';
    }
}
export interface Platform {
    readonly kind: PlatformKind;
    login(): Promise<{ code: string }>;
    request<T>(url: string, options: HttpOptions): Promise<T>;
}
export interface SidebarPlatform extends Platform {
    openSidebar(): Promise<void>;
}
export interface RewardedVideoAd {
    load?(): Promise<void>;
    show(): Promise<void>;
    onClose(callback: (result?: { isEnded?: boolean }) => void): void;
    offClose?(callback: (result?: { isEnded?: boolean }) => void): void;
    onError?(callback: (error: unknown) => void): void;
    offError?(callback: (error: unknown) => void): void;
}
export interface RewardedAdPlatform extends Platform {
    showRewardedAd(adUnitId: string): Promise<boolean>;
}
export interface MiniGameHost {
    login(options: PlatformLoginOptions & {
        success: (result: { code?: string; anonymousCode?: string; isLogin?: boolean }) => void;
        fail: (error: unknown) => void;
    }): void;
    request(options: { url: string; method: string; data?: unknown; header: Record<string, string>; timeout: number;
        success: (result: { statusCode: number; data: unknown }) => void; fail: (error: unknown) => void }): void;
    checkScene?(options: { scene: string; success: (result: { isExist: boolean }) => void; fail: (error: unknown) => void }): void;
    navigateToScene?(options: { scene: string; success: () => void; fail: (error: unknown) => void }): void;
    onShow?(callback: (options: { scene?: string }) => void): void;
    offShow?(callback: (options: { scene?: string }) => void): void;
    createRewardedVideoAd?(options: { adUnitId: string }): RewardedVideoAd;
}
const LOGIN_TIMEOUT_MS = 20000;

function providerLabel(kind: 'wx' | 'tt'): string {
    return kind === 'tt' ? '抖音' : '微信';
}

function loginFailure(kind: 'wx' | 'tt', error: unknown): PlatformLoginError {
    const value = error as { errMsg?: unknown; errCode?: unknown; errNo?: unknown };
    const detail = typeof value?.errMsg === 'string' ? value.errMsg : '';
    if (/cancel|deny|denied|拒绝|取消/i.test(detail)) {
        return new PlatformLoginError('PLATFORM_LOGIN_CANCELLED', `${providerLabel(kind)}登录已取消`);
    }
    if (/not\s*support|unsupported|不支持/i.test(detail)) {
        return new PlatformLoginError('PLATFORM_LOGIN_UNSUPPORTED', `当前${providerLabel(kind)}版本不支持登录，请升级后重试`);
    }
    return new PlatformLoginError('PLATFORM_LOGIN_FAILED', `${providerLabel(kind)}登录失败，请重试`);
}

export abstract class MiniGamePlatform implements Platform {
    abstract readonly kind: 'wx' | 'tt';
    constructor(protected readonly host: MiniGameHost) {}
    login(options: PlatformLoginOptions = {}): Promise<{ code: string }> {
        return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (callback: () => void): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                callback();
            };
            const fail = (error: unknown): void => finish(() => reject(loginFailure(this.kind, error)));
            const timer = setTimeout(() => finish(() => reject(new PlatformLoginError(
                'PLATFORM_LOGIN_TIMEOUT',
                `${providerLabel(this.kind)}登录超时，请重试`,
            ))), LOGIN_TIMEOUT_MS);
            try {
                this.host.login({
                    ...options,
                    success: result => finish(() => result.code
                        ? resolve({ code: result.code })
                        : reject(new PlatformLoginError(
                            'PLATFORM_LOGIN_NO_CODE',
                            `${providerLabel(this.kind)}未返回登录凭证，请授权后重试`,
                        ))),
                    fail,
                });
            } catch (error) {
                fail(error);
            }
        });
    }
    request<T>(url: string, options: HttpOptions): Promise<T> {
        return new Promise<T>((resolve, reject) => this.host.request({ url, method: options.method, data: options.body,
            header: { 'content-type': 'application/json', ...options.headers }, timeout: options.timeoutMs ?? 15000,
            success: response => response.statusCode >= 200 && response.statusCode < 300
                ? resolve(response.data as T) : reject(new PlatformRequestError(response.statusCode, response.data)), fail: reject }));
    }
}

export function isSidebarPlatform(platform: Platform): platform is SidebarPlatform {
    return platform.kind === 'tt' && typeof (platform as Partial<SidebarPlatform>).openSidebar === 'function';
}

export function canUseSidebarEntry(kind: PlatformKind): boolean {
    return kind === 'web' || kind === 'tt';
}

export function isRewardedAdPlatform(platform: Platform): platform is RewardedAdPlatform {
    return (platform.kind === 'tt' || platform.kind === 'web') &&
        typeof (platform as Partial<RewardedAdPlatform>).showRewardedAd === 'function';
}

export function canUseRewardedAd(kind: PlatformKind): boolean {
    return kind === 'web' || kind === 'tt';
}
