import { Prefab, SpriteFrame, sp } from 'cc';
import type { Asset, AssetManager, Constructor } from 'cc';
import { BUNDLES } from '../../../core/Bundles';
import { HERO_IDS } from '../../../model/config/PrototypeConfig';
import { HERO_ICON_PATHS } from '../../../model/hero/HeroPortraits';
import type { GameApp } from '../../GameApp';
import { BATTLE_MAPS, battleContentReferences } from '../BattleContent';

const ASSET_BATCH_SIZE = 3;
const ASSET_GROUP_CONCURRENCY = 1;
const BUNDLE_CONFIG_CONCURRENCY = 2;
const LOBBY_PREWARM_BUNDLES = new Set<string>([
    BUNDLES.config,
    BUNDLES.heroes,
    BUNDLES.map,
    BUNDLES.combatShared,
    BUNDLES.combatHeroes,
]);

interface IdleWindow {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
}

function nextIdle(): Promise<void> {
    return new Promise(resolve => {
        const request = (globalThis as IdleWindow).requestIdleCallback;
        if (request) request(() => resolve(), { timeout: 1_000 });
        else setTimeout(resolve, 120);
    });
}

/** Warm likely next-step battle content in idle slices without blocking lobby UI. */
export class RemoteContentPrewarm {
    private static pending?: Promise<void>;
    private static readonly ready = new Set<string>();
    private static readonly preloaded = new Set<string>();
    private static started = false;
    private static completed = false;
    static startAfterHome(app: GameApp, shouldRun: () => boolean): void {
        if (this.pending || this.completed) return;
        // A battle entry intentionally interrupts speculative downloads. Retry from
        // the remaining cache entries when the cached lobby is shown again.
        this.run(app, this.started ? 500 : 1_000, shouldRun);
        this.started = true;
    }

    static start(app: GameApp, delayMs = 500, shouldRun: () => boolean = () => true): void {
        if (this.pending || this.completed) return;
        this.run(app, delayMs, shouldRun);
        this.started = true;
    }

    static isPending(): boolean {
        return this.pending !== undefined;
    }

    private static run(app: GameApp, delayMs: number, shouldRun: () => boolean): void {
        if (this.pending) return;
        const task = (async () => {
            if (delayMs > 0) await new Promise<void>(resolve => setTimeout(resolve, delayMs));
            if (!shouldRun()) return;
            await nextIdle();
            if (!shouldRun()) return;
            const remoteBundles = Object.entries(app.config.bundles)
                .filter(([name, definition]) =>
                    definition.delivery === 'remote' && LOBBY_PREWARM_BUNDLES.has(name))
                .map(([name]) => name);
            const configBundles = Array.from(new Set([BUNDLES.battleRuntime, ...remoteBundles]));
            console.info('[RemotePrewarm] idle prewarm begin');
            console.info(`[RemotePrewarm] bundle config prewarm begin (${configBundles.length}): ` +
                configBundles.join(', '));
            await this.runLimited(configBundles.map(name => async () => {
                if (this.ready.has(name)) return;
                const started = Date.now();
                try {
                    console.info(`[RemotePrewarm] bundle config start: ${name}`);
                    await app.res.bundle(name);
                    this.ready.add(name);
                    console.info(`[RemotePrewarm] bundle config ready: ${name} | ` +
                        `elapsedMs=${Date.now() - started}`);
                } catch (error) {
                    console.warn(`[RemotePrewarm] bundle config failed: ${name} | ` +
                        `elapsedMs=${Date.now() - started}`, error);
                }
            }), BUNDLE_CONFIG_CONCURRENCY, shouldRun);
            const readyConfigs = configBundles.filter(name => this.ready.has(name));
            const missingConfigs = configBundles.filter(name => !this.ready.has(name));
            console.info(`[RemotePrewarm] config prewarm complete ` +
                `(${readyConfigs.length}/${configBundles.length}): ${readyConfigs.join(', ')}`);
            if (missingConfigs.length > 0) {
                console.warn(`[RemotePrewarm] config prewarm unavailable: ${missingConfigs.join(', ')}`);
            }
            if (!shouldRun()) return;
            const references = battleContentReferences(HERO_IDS);
            const byBundle = new Map<string, string[]>();
            for (const reference of references) {
                const paths = byBundle.get(reference.bundle) || [];
                paths.push(reference.path);
                byBundle.set(reference.bundle, paths);
            }
            await this.runLimited(Array.from(byBundle).map(([name, paths]) => async () => {
                const started = Date.now();
                const loaded = await this.preloadBatches(app, name, paths, sp.SkeletonData, shouldRun, ASSET_BATCH_SIZE);
                if (loaded > 0)
                    console.info(`[RemotePrewarm] targeted combat content ready: ${name} ` +
                        `(${loaded} assets, ${Date.now() - started}ms)`);
            }), ASSET_GROUP_CONCURRENCY, shouldRun);
            if (!shouldRun()) return;
            await this.prewarmHeroBattleUI(app, shouldRun);
            if (!shouldRun()) return;
            await this.prewarmBattleMaps(app, shouldRun);
            if (!shouldRun()) return;
            await this.prewarmFullRemoteBundles(app, remoteBundles, shouldRun);
            if (!shouldRun()) return;
            this.completed = true;
            console.info(`[RemotePrewarm] idle prewarm complete | remoteBundles=${remoteBundles.join(',')}`);
        })();
        this.pending = task;
        const clear = (): void => { if (this.pending === task) this.pending = undefined; };
        void task.then(clear, clear);
    }

    private static preload<T extends Asset>(
        bundle: AssetManager.Bundle,
        paths: readonly string[],
        type: Constructor<T>,
        label: string,
    ): Promise<void> {
        return new Promise((resolve, reject) => {
            const requestedByUuid = new Map<string, string>();
            for (const requestedPath of paths) {
                const info = bundle.getInfoWithPath(requestedPath, type);
                if (info?.uuid) requestedByUuid.set(info.uuid, requestedPath);
            }
            const started = Date.now();
            bundle.preload([...paths], type, (finished, total, item) => {
                const file = item.url || `${item.uuid}${item.ext}`;
                const requestedPath = requestedByUuid.get(item.uuid) || '-';
                console.info(`[RemotePrewarm] asset file complete: ${label} | ` +
                    `progress=${finished}/${total} | asset=${requestedPath} | file=${file} | ` +
                    `uuid=${item.uuid} | type=${item.isNative ? 'native' : 'import'} | ` +
                    `elapsedMs=${Date.now() - started}`);
            }, error => error ? reject(error) : resolve());
        });
    }

    private static async prewarmHeroBattleUI(app: GameApp, shouldRun: () => boolean): Promise<void> {
        const paths = Array.from(new Set(HERO_IDS
            .map(id => HERO_ICON_PATHS[id])
            .filter((path): path is string => !!path)));
        // Tier 1 is local in ui_bundle; only tiers 2/3 need a remote cache entry here.
        paths.push('textures/view/card_2/spriteFrame', 'textures/view/card_3/spriteFrame');
        const started = Date.now();
        const loaded = await this.preloadBatches(
            app, BUNDLES.heroes, paths, SpriteFrame, shouldRun, ASSET_BATCH_SIZE,
        );
        if (loaded > 0)
            console.info(`[RemotePrewarm] hero battle UI ready (${loaded} assets, ${Date.now() - started}ms)`);
    }

    private static async prewarmBattleMaps(app: GameApp, shouldRun: () => boolean): Promise<void> {
        const maps = BATTLE_MAPS.filter(map => map.bundle === BUNDLES.map);
        const started = Date.now();
        const loaded = await this.preloadBatches(
            app, BUNDLES.map, maps.map(map => map.path), Prefab, shouldRun, 1,
        );
        if (loaded > 0)
            console.info(`[RemotePrewarm] battle maps ready (${loaded} maps, ${Date.now() - started}ms)`);
    }

    private static async prewarmFullRemoteBundles(
        app: GameApp,
        names: readonly string[],
        shouldRun: () => boolean,
    ): Promise<void> {
        for (const name of names) {
            if (!shouldRun()) return;
            const started = Date.now();
            try {
                const bundle = await app.res.bundle(name);
                const infos = bundle.getDirWithPath('', null);
                const byType = new Map<Constructor<Asset>, Set<string>>();
                for (const info of infos) {
                    if (!info.ctor) continue;
                    const paths = byType.get(info.ctor) ?? new Set<string>();
                    paths.add(info.path);
                    byType.set(info.ctor, paths);
                }
                console.info(`[RemotePrewarm] full bundle begin: ${name} | ` +
                    `assets=${infos.length} | groups=${byType.size}`);
                let queued = 0;
                await this.runLimited(Array.from(byType).map(([type, paths]) => async () => {
                    queued += await this.preloadBatches(
                        app, name, Array.from(paths), type, shouldRun, ASSET_BATCH_SIZE,
                    );
                }), ASSET_GROUP_CONCURRENCY, shouldRun);
                console.info(`[RemotePrewarm] full bundle complete: ${name} | ` +
                    `assets=${infos.length} | newlyQueued=${queued} | elapsedMs=${Date.now() - started}`);
            } catch (error) {
                console.warn(`[RemotePrewarm] full bundle failed: ${name} | ` +
                    `elapsedMs=${Date.now() - started}`, error);
            }
            await nextIdle();
        }
    }

    private static async preloadBatches<T extends Asset>(
        app: GameApp,
        name: string,
        paths: readonly string[],
        type: Constructor<T>,
        shouldRun: () => boolean,
        batchSize: number,
    ): Promise<number> {
        const keyFor = (path: string): string => `${name}:${type.name}:${path}`;
        const pending = paths.filter(path => !this.preloaded.has(keyFor(path)));
        if (pending.length === 0) return 0;
        let loaded = 0;
        try {
            const bundle = await app.res.bundle(name);
            for (let offset = 0; offset < pending.length; offset += batchSize) {
                if (!shouldRun()) return loaded;
                const batch = pending.slice(offset, offset + batchSize);
                const batchStarted = Date.now();
                console.info(`[RemotePrewarm] asset download start: ${name} | ` +
                    `assets=${batch.length} | progress=${offset}/${pending.length} | paths=${batch.join(',')}`);
                try {
                    // Speculative content stays in the bundle cache and is not retained by
                    // the application scope, so unused settings/maps can still be reclaimed.
                    await this.preload(bundle, batch, type, name);
                    for (const path of batch) this.preloaded.add(keyFor(path));
                    loaded += batch.length;
                    console.info(`[RemotePrewarm] asset download complete: ${name} | ` +
                        `assets=${batch.length} | progress=${loaded}/${pending.length} | ` +
                        `elapsedMs=${Date.now() - batchStarted}`);
                } catch (error) {
                    console.warn(`[RemotePrewarm] asset download failed: ${name} | first=${batch[0]} | ` +
                        `elapsedMs=${Date.now() - batchStarted}`, error);
                }
                await nextIdle();
            }
            this.ready.add(name);
        } catch (error) {
            console.warn(`[RemotePrewarm] bundle prewarm failed: ${name}`, error);
        }
        return loaded;
    }

    private static async runLimited(
        tasks: readonly (() => Promise<void>)[],
        concurrency: number,
        shouldRun: () => boolean,
    ): Promise<void> {
        let next = 0;
        const worker = async (): Promise<void> => {
            while (shouldRun()) {
                const index = next++;
                if (index >= tasks.length) return;
                await tasks[index]();
                await nextIdle();
            }
        };
        await Promise.all(Array.from(
            { length: Math.min(concurrency, tasks.length) },
            () => worker(),
        ));
    }

    static resetForTesting(): void {
        this.ready.clear();
        this.preloaded.clear();
        this.pending = undefined;
        this.started = false;
        this.completed = false;
    }
}
