import { SceneFlow } from '../SceneFlow';
import { ResourceScope } from '../../core/ResourceScope';
import { BUNDLES } from '../../core/Bundles';
import { _decorator, Component, director, game, instantiate, isValid, Label, Node, Prefab } from 'cc';
import { GameApp } from '../GameApp';
import { HomeController } from './HomeController';
import { MainPageRouter } from '../main/MainPageRouter';
import { MainShellView, MainPage } from '../../ui/main/MainShellView';
import { HeroesController } from '../heroes/HeroesController';
import { SeasonController } from '../season/SeasonController';
import { ModalHost } from '../../ui/common/ModalHost';
import { HOME_READY_EVENT } from '../StartupFlow';
import { StartupTrace } from '../../core/StartupTrace';
const { ccclass } = _decorator;
const HERO_WAITING_MIN_MS = 1000;

/** Douyin can lose a downloaded temp file before Cocos reads it; the page can stay interactive. */
export function isRecoverableDouyinTempFileError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    const tempPath = /ttfile:\/\/temp\/tma\/downloadfile\//i.test(message);
    const readFailure = /(?:read\s*file.*(?:fail|failed)|no such file or directory)/i.test(message);
    const retryExhausted = /downloadFile:fail temp file unavailable after retry/i.test(message);
    return retryExhausted || (tempPath && readFailure);
}

/** Scene owns the Canvas; the bundle owns the complete editable HomeView prefab. */
@ccclass('HomeShellController')
export class HomeShellController extends Component {
    private resources?: ResourceScope;
    private router?: MainPageRouter;
    private shell?: MainShellView;
    private selection = 0;
    onLoad(): void {
        // The boot loader owns the loading cover. If this scene is entered from
        // battle, hide its startup art before the first frame so returning from
        // settlement never flashes the loading background.
        const startupBackground = this.node.getChildByName('StartupBackground');
        if (startupBackground) startupBackground.active = false;
    }
    async start(): Promise<void> {
        try {
            const app = GameApp.instance;
            await app.initialize();
            await app.prepareSession();
            if (!isValid(this, true)) return;
            this.resources = SceneFlow.instance.resourcesFor('home');
            const [prefab, modalPrefab] = await Promise.all([this.resources.load(BUNDLES.ui, 'prefabs/main/MainShell', Prefab),
                this.resources.load(BUNDLES.ui, 'prefabs/common/ModalLayer', Prefab)]);
            if (!isValid(this, true)) return;
            const view = instantiate(prefab); this.node.addChild(view);
            this.shell = view.getComponent(MainShellView) ?? undefined;
            if (!this.shell) throw new Error('MainShell requires MainShellView');
            this.shell.initialize(page => { void this.select(page); });
            const modalNode = instantiate(modalPrefab); view.addChild(modalNode);
            const modals = modalNode.getComponent(ModalHost);
            if (!modals) throw new Error('ModalLayer requires ModalHost');
            modals.initialize();
            this.router = new MainPageRouter(this.shell.host, app.res, {
                home: { bundle: BUNDLES.ui, path: 'prefabs/home/HomeView', create: async (root, scope) => {
                    const controller = root.getComponent(HomeController);
                    if (!controller) throw new Error('HomeView requires HomeController');
                    controller.navigate = page => this.select(page);
                    controller.mountOverlay = node => {
                        // GlobalUI survives scene changes and already owns a full-screen canvas/camera.
                        // Keeping the matching view there avoids the blank frame between main and battle.
                        const host = director.getScene()?.getChildByName('GlobalUI') ?? this.node;
                        const layer = host.layer;
                        const setLayer = (child: Node): void => { child.layer = layer; child.children.forEach(setLayer); };
                        setLayer(node);
                        host.addChild(node);
                        node.setSiblingIndex(host.children.length - 1);
                    };
                    controller.navigationBusy = busy => this.shell?.navigationBusy(busy);
                    controller.waiting = visible => this.shell?.setWaiting(visible);
                    controller.report = message => this.shell?.status(message);
                    await controller.initialize(scope, modals);
                    return {
                        show: () => controller.show(),
                        hide: () => controller.hide(),
                        destroy: () => controller.dispose(),
                    };
                } },
                heroes: { bundle: BUNDLES.heroes, path: 'prefabs/heroes/HeroCollection', create: async (root, scope) => {
                    const controller = root.getComponent(HeroesController);
                    if (!controller) throw new Error('HeroCollection requires HeroesController');
                    await controller.initialize(scope, app.heroes, modals);
                    return { show: () => controller.show(), hide: () => controller.hide(), destroy: () => controller.dispose() };
                } },
                season: { bundle: BUNDLES.seasonContent, path: 'ui/prefabs/season/SeasonView', create: async (root, scope) => {
                    const controller = root.getComponent(SeasonController);
                    if (!controller) throw new Error('SeasonView requires SeasonController');
                    await controller.initialize(scope, app.seasons, app.player.netStars ?? 0, modals);
                    return { show: () => controller.show(), hide: () => controller.hide(), destroy: () => controller.dispose() };
                } },
            });
            await this.select('home');
            if (!isValid(this, true)) return;
            const status = this.node.getChildByName('ShellStatus'); if (status) status.active = false;
            game.emit(HOME_READY_EVENT, true);
            StartupTrace.mark('lobby-ready');
        } catch (error) {
            if (!isValid(this, true)) return;
            console.error('[Home shell]', error);
            const label = this.node.getChildByName('ShellStatus')?.getComponent(Label);
            if (label) { label.string = '大厅加载失败，请重新启动。'; label.node.active = true; }
            game.emit(HOME_READY_EVENT, false);
        }
    }
    private async select(page: MainPage): Promise<void> {
        const selection = ++this.selection;
        this.shell?.status('');
        this.shell?.navigationBusy(true);
        const waiting = (page === 'heroes' || page === 'season') && !this.router?.isLoaded(page);
        const waitingStarted = waiting ? Date.now() : 0;
        if (waiting) this.shell?.setWaiting(true);
        try {
            const changed = await this.router?.show(page);
            if (page === 'heroes' && waiting && changed) {
                const remaining = HERO_WAITING_MIN_MS - (Date.now() - waitingStarted);
                if (remaining > 0) await new Promise<void>(resolve => setTimeout(resolve, remaining));
            }
            if (!isValid(this, true) || selection !== this.selection) return;
            if (changed) { this.shell?.selected(page); this.shell?.status(''); }
        } catch (error) {
            if (isValid(this, true) && selection === this.selection) {
                if (isRecoverableDouyinTempFileError(error)) {
                    // Keep the current page usable. The download layer has already retried.
                    console.warn('[Home shell] recoverable Douyin temp-file load failure', error);
                    this.shell?.status('');
                } else {
                    this.shell?.status(`页面加载失败，可再次点击重试：${String(error)}`);
                }
            }
        } finally {
            if (selection === this.selection) {
                this.shell?.setWaiting(false);
                this.shell?.navigationBusy(false);
            }
        }
    }
    onDestroy(): void {
        this.selection++;
        try { this.router?.destroy(); } finally { this.shell?.dispose(); this.resources?.dispose(); }
        this.router = undefined; this.shell = undefined; this.resources = undefined;
    }
}
