import { DEBUG, EDITOR, PREVIEW } from 'cc/env';

/** Local joint debugging may use loopback or an RFC1918 LAN address, never a public HTTP endpoint. */
const DEVELOPMENT_HTTP_URL = /^http:\/\/(?:(?:localhost|127\.0\.0\.1|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?::\d+)?|\[::1\](?::\d+)?)(?:\/|$)/;

export interface BundleDefinition {
    delivery: 'subpackage' | 'remote';
    priority: number;
    dependencies: string[];
}
export interface AppConfig {
    version: string;
    minimumClientVersion: string;
    apiBaseUrl: string;
    /** Loopback API used only by editor Game View and browser preview; empty disables the override. */
    devApiBaseUrl?: string;
    remoteBaseUrl: { web: string; wx: string; tt: string };
    /** Package-owned fallback when the remote version manifest and its local cache are unavailable. */
    remoteVersion: string;
    /** Douyin rewarded-video placement used to unlock the daily free wheel draw. */
    douyinRewardedAdUnitId?: string;
    /** Gravity Engine options; startup remains Douyin-only even if this object exists. */
    gravity?: {
        enabled: boolean;
        accessToken: string;
    };
    /** Runtime loading and build checks share this delivery manifest. */
    bundles: Record<string, BundleDefinition>;
}
export function parseConfig(value: unknown): AppConfig {
    const c = value as AppConfig;
    if (!c || typeof c.version !== 'string' || typeof c.minimumClientVersion !== 'string' || typeof c.apiBaseUrl !== 'string' ||
        !c.remoteBaseUrl || typeof c.remoteVersion !== 'string')
        throw new Error('Invalid bootstrap configuration');
    if (!/^v?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(c.remoteVersion))
        throw new Error(`Invalid remote version: ${c.remoteVersion}`);
    if (c.douyinRewardedAdUnitId !== undefined &&
        (typeof c.douyinRewardedAdUnitId !== 'string' || c.douyinRewardedAdUnitId.length > 128))
        throw new Error('Invalid Douyin rewarded ad unit id');
    if (c.gravity !== undefined) {
        if (!c.gravity || typeof c.gravity !== 'object' || typeof c.gravity.enabled !== 'boolean' ||
            typeof c.gravity.accessToken !== 'string')
            throw new Error('Invalid Gravity configuration');
        if (c.gravity.enabled && (!c.gravity.accessToken.trim() || c.gravity.accessToken.length > 256))
            throw new Error('Invalid Gravity access token');
    }
    for (const key of ['web', 'wx', 'tt'] as const) {
        const url = c.remoteBaseUrl[key];
        if (typeof url !== 'string' || (url && !/^https:\/\//.test(url))) throw new Error(`Invalid CDN URL: ${key}`);
    }
    const localDevelopmentApi = DEBUG && DEVELOPMENT_HTTP_URL.test(c.apiBaseUrl);
    if (c.apiBaseUrl && !/^https:\/\//.test(c.apiBaseUrl) && !localDevelopmentApi) throw new Error('API requires HTTPS');
    if (c.devApiBaseUrl !== undefined && (typeof c.devApiBaseUrl !== 'string' ||
        (c.devApiBaseUrl && !DEVELOPMENT_HTTP_URL.test(c.devApiBaseUrl))))
        throw new Error('Invalid development API URL');
    if (!c.bundles || typeof c.bundles !== 'object' || Array.isArray(c.bundles)) throw new Error('Missing bundle manifest');
    const visited = new Set<string>(), visiting = new Set<string>();
    const visit = (name: string): void => {
        if (visiting.has(name)) throw new Error(`Cyclic bundle dependency: ${name}`);
        if (visited.has(name)) return;
        const bundle = c.bundles[name];
        if (!bundle || !['subpackage', 'remote'].includes(bundle.delivery) || !Number.isInteger(bundle.priority) ||
            bundle.priority < 0 || bundle.priority > 6 || !Array.isArray(bundle.dependencies) ||
            !/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`Invalid bundle definition: ${name}`);
        visiting.add(name);
        for (const dependency of bundle.dependencies) {
            if (typeof dependency !== 'string') throw new Error(`Invalid bundle dependency: ${name}`);
            visit(dependency);
            if (bundle.delivery === 'subpackage' && c.bundles[dependency].delivery === 'remote')
                throw new Error(`Local bundle cannot statically depend on remote content: ${name}`);
            if (c.bundles[dependency].priority <= bundle.priority)
                throw new Error(`Shared bundle must have higher priority: ${name} -> ${dependency}`);
        }
        visiting.delete(name); visited.add(name);
    };
    Object.keys(c.bundles).forEach(visit);
    return c;
}

/** Editor Game View and browser preview default to the loopback server so local joint debugging needs no config edits. */
export function resolveApiBaseUrl(config: AppConfig): string {
    return (PREVIEW || EDITOR) && config.devApiBaseUrl ? config.devApiBaseUrl : config.apiBaseUrl;
}
