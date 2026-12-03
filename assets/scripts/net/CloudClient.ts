import { sys } from 'cc';
import { Api, ApiError } from './Api';
import type { CloudBootstrap } from './CloudTypes';
import type { Platform } from '../sdk/Platform';

const AUTH_KEY = 'runestone.auth.v2';
const DEVICE_KEY = 'runestone.device.v2';

interface LoginResponse {
    token: string;
    playerId: string;
    expiresIn: number;
    created?: boolean;
    openid?: string;
}

/** Owns platform login, cached JWT and one automatic relogin after a 401. */
export class CloudClient {
    private token = '';
    private loginPending?: Promise<LoginResponse>;
    private lastLoginCreated = false;
    private lastAnalyticsClientId = '';
    constructor(readonly api: Api, private platform: Platform) {}

    get cachedToken(): string { return this.token; }
    get loginCreated(): boolean { return this.lastLoginCreated; }
    get analyticsClientId(): string { return this.lastAnalyticsClientId; }

    async bootstrap(): Promise<CloudBootstrap> {
        const state = await this.request<CloudBootstrap>('/player/bootstrap');
        if (typeof state.analyticsClientId === 'string' && state.analyticsClientId) {
            this.lastAnalyticsClientId = state.analyticsClientId;
        }
        return state;
    }

    async request<T>(path: string, options: { method: 'GET' | 'POST' | 'PUT' | 'PATCH'; body?: unknown } = { method: 'GET' }, retry = true): Promise<T> {
        if (!this.token) this.token = this.restoreToken();
        this.api.setToken(this.token);
        if (!this.token) await this.login();
        try {
            return await this.api.request<T>(path, options);
        } catch (error) {
            if (retry && error instanceof ApiError && error.statusCode === 401) {
                this.clearToken();
                await this.login();
                return this.request<T>(path, options, false);
            }
            throw error;
        }
    }

    async login(): Promise<LoginResponse> {
        if (this.loginPending) return this.loginPending;
        const pending = this.performLogin();
        this.loginPending = pending;
        try {
            return await pending;
        } finally {
            if (this.loginPending === pending) this.loginPending = undefined;
        }
    }

    private async performLogin(): Promise<LoginResponse> {
        const provider = this.platform.kind;
        const body = provider === 'web'
            ? { provider: 'dev', devId: this.deviceId() }
            : { provider, code: (await this.platform.login()).code };
        const response = await this.api.request<LoginResponse>('/auth/login', { method: 'POST', body });
        this.validateLoginResponse(response);
        this.lastLoginCreated = response.created === true;
        if (typeof response.openid === 'string' && response.openid) this.lastAnalyticsClientId = response.openid;
        this.token = response.token;
        this.api.setToken(this.token);
        try { sys.localStorage.setItem(this.authKey, this.token); } catch (error) { console.warn('[Cloud] token cache failed', error); }
        return response;
    }

    clearToken(): void {
        this.token = '';
        this.lastLoginCreated = false;
        this.lastAnalyticsClientId = '';
        this.api.setToken(undefined);
        try { sys.localStorage.removeItem(this.authKey); } catch { /* best effort */ }
    }

    private restoreToken(): string {
        try { return sys.localStorage.getItem(this.authKey) ?? ''; } catch { return ''; }
    }

    private get authKey(): string { return `${AUTH_KEY}.${this.platform.kind}`; }

    private validateLoginResponse(response: LoginResponse): void {
        if (!response || typeof response.token !== 'string' || response.token.length < 16 || response.token.length > 4096 ||
            typeof response.playerId !== 'string' || !/^[1-9]\d{5,7}$/.test(response.playerId) ||
            !Number.isSafeInteger(response.expiresIn) || response.expiresIn <= 0) {
            throw new Error('登录服务返回的数据无效，请重试');
        }
    }

    private deviceId(): string {
        const key = `${DEVICE_KEY}.${this.platform.kind}`;
        let value = '';
        try { value = sys.localStorage.getItem(key) ?? ''; } catch { /* regenerate below */ }
        if (!value) {
            value = `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
            try { sys.localStorage.setItem(key, value); } catch (error) { console.warn('[Cloud] device cache failed', error); }
        }
        return value;
    }
}
