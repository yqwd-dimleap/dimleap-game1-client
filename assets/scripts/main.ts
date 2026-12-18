import { _decorator, Component, director, Director, game, isValid, Node, PhysicsSystem2D } from 'cc';
import { SceneFlow } from './game/SceneFlow';
import { LoadingPanel } from './ui/loading/LoadingPanel';
import { GameApp } from './game/GameApp';
import { StartupTrace } from './core/StartupTrace';
import { BATTLE_READY_EVENT, HOME_READY_EVENT, LOBBY_VISIBLE_EVENT, StartupFlow } from './game/StartupFlow';
import { ToastService } from './ui/common/ToastService';
import { DEBUG } from 'cc/env';
import { GM_VISIBLE } from './core/Gm';
const { ccclass } = _decorator;
@ccclass('BootController')
export class BootController extends Component {
    private loading!: LoadingPanel;
    private flow?: StartupFlow;
    private busy = false;
    private globalUI?: Node;
    private homeReady?: Promise<boolean>;
    private resolveHomeReady?: (ready: boolean) => void;
    private battleReady?: Promise<boolean>;
    private resolveBattleReady?: (ready: boolean) => void;
    private lastLoadingBucket = -1;
    start(): void {
        this.loading = this.getComponent(LoadingPanel)!;
        PhysicsSystem2D.instance.enable = false;
        game.frameRate = 30;
        (game as any).on(HOME_READY_EVENT, this.onHomeReady, this);
        (game as any).on(BATTLE_READY_EVENT, this.onBattleReady, this);
        (globalThis as any).__runeStartup = { snapshot: () => StartupTrace.snapshot() };
        if (GM_VISIBLE) this.installTutorialTestSwitch();
        director.once(Director.EVENT_AFTER_DRAW, this.afterFirstDraw, this);
    }
    private installTutorialTestSwitch(): void {
        if (typeof document === 'undefined' || typeof document.createElement !== 'function' || !document.body) return;
        const id = 'rune-tutorial-test-switch';
        document.getElementById(id)?.remove();
        const button = document.createElement('button');
        button.id = id;
        button.type = 'button';
        Object.assign(button.style, {
            position: 'fixed',
            right: '16px',
            bottom: '16px',
            zIndex: '2147483000',
            padding: '9px 16px',
            borderRadius: '999px',
            border: '1px solid rgba(255,255,255,.35)',
            color: '#fff',
            font: '600 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
            cursor: 'pointer',
            boxShadow: '0 6px 18px rgba(0,0,0,.35)',
            transition: 'background .15s ease, border-color .15s ease',
        });
        const render = (): void => {
            const forced = GameApp.instance.tutorial.forceForTesting();
            button.textContent = `新手引导测试：${forced ? '开' : '关'}`;
            button.style.background = forced ? '#166534' : '#1f2937';
            button.style.borderColor = forced ? '#4ade80' : 'rgba(255,255,255,.35)';
            button.setAttribute('aria-pressed', String(forced));
            button.title = forced
                ? '已开启：进入战斗将强制播放新手引导'
                : '已关闭：按服务端新手状态决定是否进入引导';
        };
        button.addEventListener('click', () => {
            const tutorial = GameApp.instance.tutorial;
            tutorial.setForceForTesting(!tutorial.forceForTesting());
            render();
        });
        render();
        document.body.appendChild(button);
    }
    private afterFirstDraw(): void {
        StartupTrace.mark('boot-first-draw');
        // Optional browser-preview cover; mini-game startup has no DOM.
        (globalThis as any).__dismissStartupCover?.();
        this.scheduleOnce(() => { void this.load(); }, 0);
    }
    private async load(): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        this.lastLoadingBucket = -1;
        this.prepareHomeReadyGate();
        this.prepareBattleReadyGate();
        StartupTrace.mark('loading-start');
        this.loading.begin('符石战场', () => { void this.load(); });
        try {
            const app = GameApp.instance;
            if (!this.flow) this.flow = new StartupFlow({
                initialize: async () => {
                    await app.initialize();
                    await this.installGlobalUI();
                },
                checkVersion: () => app.checkVersion(),
                preloadBootBundles: report => SceneFlow.instance.preloadBootBundles(report),
                prepareSession: () => app.prepareSession(),
                prepareTutorial: report => SceneFlow.instance.prepareTutorial(report),
                enterHome: async report => {
                    if (app.tutorial.needsTutorial()) {
                        report({ progress: 0.05, message: '准备新手对局' });
                        await app.startTutorialBattle();
                        await SceneFlow.instance.enter('battle', report);
                        return;
                    }
                    report({ progress: 0.05, message: '加载大厅界面' });
                    await SceneFlow.instance.prepareHome();
                    report({ progress: 0.7, message: '进入大厅' });
                    await SceneFlow.instance.enter('home', state => report({
                        progress: Math.min(state.progress, .94),
                        message: state.message,
                    }));
                },
            });
            await this.flow.run(state => {
                if (this.isValid) this.loading.setProgress(state);
                const bucket = Math.floor(state.progress * 10) * 10;
                if (bucket > this.lastLoadingBucket && bucket > 0) {
                    this.lastLoadingBucket = bucket;
                    StartupTrace.event(`loading-${bucket}%`, state.message);
                }
            });
            StartupTrace.mark('startup-flow-complete');
            if (app.tutorial.needsTutorial()) {
                this.loading.setProgress({ progress: .99, message: '显示新手对局' });
                const ready = await this.waitForBattleReady(20);
                if (!ready) throw new Error('战斗首屏未能完成初始化');
                await new Promise<void>(resolve => director.once(Director.EVENT_AFTER_DRAW, resolve));
            } else {
                this.loading.setProgress({ progress: .98, message: '显示大厅界面' });
                const ready = await this.waitForHomeReady(20);
                if (!ready) throw new Error('大厅首页未能完成初始化');
                await new Promise<void>(resolve => director.once(Director.EVENT_AFTER_DRAW, resolve));
            }
            if (!this.isValid) return;
            await this.loading.finish('加载完成');
            this.loading.hide();
            game.emit(LOBBY_VISIBLE_EVENT);
            StartupTrace.mark('first-screen-complete');
            this.node.destroy();
        }
        catch (error) {
            StartupTrace.event('startup-failed', String(error));
            SceneFlow.instance.abandonPreparations();
            if (this.isValid) this.loading.fail(error);
        }
        finally { this.busy = false; }
    }
    private async installGlobalUI(): Promise<void> {
        if (this.globalUI?.isValid) return;
        const root = director.getScene()?.getChildByName('GlobalUI');
        if (!root) throw new Error('Boot scene requires GlobalUI prefab instance');
        this.globalUI = root;
        if (!director.isPersistRootNode(root)) director.addPersistRootNode(root);
        this.node.setParent(root, false);
        this.node.setPosition(0, 0, 0);
        this.node.setSiblingIndex(root.children.length - 1);
        this.setLayer(this.node, root.layer);
        if (DEBUG) (globalThis as any).__runeToast = (message: string) => ToastService.show(message);
    }
    private prepareHomeReadyGate(): void {
        this.resolveHomeReady?.(false);
        this.homeReady = new Promise(resolve => { this.resolveHomeReady = resolve; });
    }
    private prepareBattleReadyGate(): void {
        this.resolveBattleReady?.(false);
        this.battleReady = new Promise(resolve => { this.resolveBattleReady = resolve; });
    }
    private onHomeReady(ready: boolean): void {
        const resolve = this.resolveHomeReady;
        this.resolveHomeReady = undefined;
        resolve?.(ready);
    }
    private onBattleReady(ready: boolean): void {
        const resolve = this.resolveBattleReady;
        this.resolveBattleReady = undefined;
        resolve?.(ready);
    }
    private waitForHomeReady(seconds: number): Promise<boolean> {
        return this.waitForGate(this.homeReady, seconds, `大厅首页加载超时（${seconds}s）`);
    }
    private waitForBattleReady(seconds: number): Promise<boolean> {
        return this.waitForGate(this.battleReady, seconds, `战斗首屏加载超时（${seconds}s）`);
    }
    private waitForGate(gate: Promise<boolean> | undefined, seconds: number, timeoutMessage: string): Promise<boolean> {
        const ready = gate;
        if (!ready) return Promise.resolve(false);
        return new Promise<boolean>((resolve, reject) => {
            let settled = false;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                reject(new Error(timeoutMessage));
            }, seconds * 1000);
            ready.then(value => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(value);
            }, error => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(error);
            });
        });
    }
    private setLayer(node: Node, layer: number): void {
        node.layer = layer;
        for (const child of node.children) this.setLayer(child, layer);
    }
    onDestroy(): void {
        director.off(Director.EVENT_AFTER_DRAW, this.afterFirstDraw, this);
        (game as any).off(HOME_READY_EVENT, this.onHomeReady, this);
        (game as any).off(BATTLE_READY_EVENT, this.onBattleReady, this);
        this.resolveHomeReady?.(false);
        this.resolveHomeReady = undefined;
        this.resolveBattleReady?.(false);
        this.resolveBattleReady = undefined;
    }
}
