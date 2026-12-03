import { _decorator, Button, game, instantiate, isValid, Node, Prefab, SpriteFrame, sp, PhysicsSystem2D } from 'cc';
import { ResourceScope } from '../../core/ResourceScope';
import { BUNDLES } from '../../core/Bundles';
import { createBattleMatch } from '../../model/battle/BattleMatch';
import { MatchView } from '../battle/presentation/MatchView';
import { MatchOverlayHandoff } from '../battle/MatchOverlayHandoff';
import { MATCH_SPINE_PATH } from '../battle/BattleContent';
import { StartupTrace } from '../../core/StartupTrace';
import { UIBase } from '../../ui/UIBase';
import type { MainPage } from '../../ui/main/MainShellView';
import { GameApp } from '../GameApp';
import { SceneFlow } from '../SceneFlow';
import { loadPlayerAvatars } from '../../ui/common/PlayerUIAssets';
import { MiddleNavView } from '../../ui/main/MiddleNavView';
import { PlayerInfoView } from '../../ui/main/PlayerInfoView';
import type { ModalPresenter } from '../../ui/common/ModalHost';
import { PlayerSettingsController } from './PlayerSettingsController';
import { MeritRewardController } from '../season/MeritRewardController';
import { ToastService } from '../../ui/common/ToastService';
import { RemoteContentPrewarm } from '../battle/tutorial/RemotePrewarm';
import { AudioService } from '../../audio/AudioService';
import { AUDIO_CLIPS } from '../../audio/AudioCatalog';
import { canUseSidebarEntry } from '../../sdk/Platform';
const { ccclass } = _decorator;

/** The current authored home page owns only its battle entry. BottomNav owns page navigation. */
@ccclass('HomeController')
export class HomeController extends UIBase {
    private middle?: MiddleNavView;
    private battleButton?: Button;
    private readonly onBattleButtonClick = (): void => { void this.enterBattle(); };
    private sidebarButton?: Button;
    private readonly onSidebarButtonClick = (): void => {
        AudioService.playButton();
        this.settings?.openSidebar();
    };
    private wheelButton?: Button;
    private readonly onWheelButtonClick = (): void => {
        AudioService.playButton();
        this.settings?.openWheel();
    };
    private busy = false;
    private matching?: Node;
    private matchResources?: ResourceScope;
    private profileOff?: () => void;
    private disposed = false;
    private meritGeneration = 0;
    private settings?: PlayerSettingsController;
    private rewards?: MeritRewardController;
    private playerInfo?: PlayerInfoView;
    navigate?: (page: MainPage) => Promise<void>;
    mountOverlay?: (node: Node) => void;
    navigationBusy?: (busy: boolean) => void;
    waiting?: (visible: boolean) => void;
    report?: (message: string) => void;
    async initialize(resources: ResourceScope, modals: ModalPresenter): Promise<void> {
        game.frameRate = 30; PhysicsSystem2D.instance.enable = false;
        const player = this.node.getChildByName('PlayerInfo')?.getComponent(PlayerInfoView);
        if (!player) throw new Error('HomeView requires PlayerInfo/PlayerInfoView');
        const app = GameApp.instance;
        this.playerInfo = player;
        this.settings = new PlayerSettingsController(
            app, modals, message => this.report?.(message),
            visible => this.waiting?.(visible),
        );
        this.rewards = new MeritRewardController(app, modals, message => this.report?.(message),
            () => this.refreshMiddleMerit());
        const sidebarNode = this.node.getChildByName('btn_cebianlan');
        const showSidebar = canUseSidebarEntry(app.platform.kind);
        if (sidebarNode) {
            this.sidebarButton = sidebarNode.getComponent(Button) ?? undefined;
            sidebarNode.active = showSidebar;
            if (showSidebar) {
                if (!this.sidebarButton) throw new Error('HomeView btn_cebianlan requires Button');
                sidebarNode.on(Button.EventType.CLICK, this.onSidebarButtonClick, this);
            }
        }
        const wheelButtonNode = this.node.getChildByName('btn_wheelgame');
        if (!wheelButtonNode) throw new Error('HomeView requires btn_wheelgame');
        this.wheelButton = wheelButtonNode.getComponent(Button) ?? undefined;
        if (!this.wheelButton) throw new Error('HomeView btn_wheelgame requires Button');
        wheelButtonNode.on(Button.EventType.CLICK, this.onWheelButtonClick, this);
        player.initialize(() => this.settings?.open());
        this.profileOff = app.events.on('profile:changed', profile => {
            void player.renderPlayer(profile, resources).catch(error => {
                if (isValid(this, true)) this.report?.(`玩家信息加载失败：${String(error)}`);
            });
        });
        // Rank art lives in a remote bundle; render the shell immediately and fill
        // the badge without blocking first-screen interactivity.
        void player.renderPlayer(app.profile, resources).catch(error => {
            if (isValid(this, true)) this.report?.(`玩家信息加载失败：${String(error)}`);
        });
        if (!isValid(this, true)) return;
        const legacyMiddle = this.node.getChildByName('MiddleNav');
        this.middle = legacyMiddle?.getComponent(MiddleNavView) ?? undefined;
        const battleNode = this.node.getChildByName('btn_battle') ?? legacyMiddle?.getChildByName('btn_battle');
        if (this.middle) {
            this.middle.initialize(() => { void this.enterBattle(); }, () => { void this.navigate?.('season'); }, {
                claim: reward => this.rewards?.claim(reward),
                detail: (reward, anchor) => this.rewards?.detail(reward, anchor),
            });
            this.middle.setEnabled(true);
            this.refreshMiddleMerit();
        } else {
            this.battleButton = battleNode?.getComponent(Button) ?? undefined;
            if (!this.battleButton) throw new Error('HomeView requires btn_battle/Button or MiddleNav/MiddleNavView');
            this.battleButton.node.on(Button.EventType.CLICK, this.onBattleButtonClick, this);
            this.battleButton.interactable = true;
        }
        StartupTrace.mark('home-interactive');
        // MainPageRouter calls show() immediately after initialize(). Keep music ownership
        // there so the first render does not queue two plays against the same audio source.
        RemoteContentPrewarm.startAfterHome(app, () => !this.disposed && !this.busy);
    }
    show(): void {
        // Cached home pages do not run initialize again after returning from battle.
        AudioService.playMusic(AUDIO_CLIPS.musicMenu);
        this.refreshMiddleMerit();
        RemoteContentPrewarm.startAfterHome(GameApp.instance, () => !this.disposed && !this.busy);
    }
    hide(): void {}
    private refreshMiddleMerit(): void {
        if (!this.middle || this.disposed) return;
        const generation = ++this.meritGeneration;
        const seasons = GameApp.instance.seasons;
        this.middle.renderMerit(seasons.prototypeSnapshot().season);
        if (!seasons.available) return;
        void seasons.load().then(snapshot => {
            if (snapshot && !this.disposed && generation === this.meritGeneration && isValid(this, true))
                this.middle?.renderMerit(snapshot.season);
        }).catch(error => console.warn('[MiddleNav] season merit refresh failed:', error));
    }
    private async enterBattle(): Promise<void> {
        if (this.busy) return;
        AudioService.playButton();
        if (!GameApp.instance.heroes.snapshot().lineup.some(Boolean)) {
            ToastService.show('至少选择一个英雄上阵');
            return;
        }
        AudioService.stopMusic();
        this.busy = true;
        if (this.middle) this.middle.setEnabled(false);
        if (this.battleButton) this.battleButton.interactable = false;
        this.navigationBusy?.(true);
        const app = GameApp.instance;
        const waiting = this.waiting;
        const needsDownload = RemoteContentPrewarm.isPending() ||
            [BUNDLES.battleRuntime, BUNDLES.heroes, BUNDLES.map, BUNDLES.combatShared, BUNDLES.combatHeroes]
                .some(bundle => !app.res.isBundleLoaded(bundle));
        let handedOffMatch: ReturnType<typeof MatchOverlayHandoff.hold> | undefined;
        if (needsDownload) waiting?.(true);
        try {
            this.report?.('');
            const scope = this.matchResources = app.res.createScope('matching:home');
            if (app.tutorial.needsTutorial()) {
                await app.startTutorialBattle();
            }
            else await app.startBattle();
            const [prefab, avatars] = await Promise.all([
                scope.load(BUNDLES.battleRuntime, 'prefabs/MatchView', Prefab),
                loadPlayerAvatars(scope),
            ]);
            if (!isValid(this, true)) return;
            const match = app.battleMatch = createBattleMatch(Math.random, Date.now(), app.profile);
            this.matching = instantiate(prefab as Prefab);
            if (!this.mountOverlay) throw new Error('Home overlay host missing');
            this.mountOverlay(this.matching);
            const view = this.matching.getComponent(MatchView)!; view.initialize(match, avatars as SpriteFrame[]);
            handedOffMatch = MatchOverlayHandoff.hold(this.matching, scope);
            // Ownership moved to the persistent handoff entry; the home scene must not
            // destroy the matching view while the battle scene is being activated.
            this.matching = undefined;
            this.matchResources = undefined;
            void scope.load(BUNDLES.battleRuntime, MATCH_SPINE_PATH, sp.SkeletonData).then(data => {
                if (isValid(view, true)) view.animate(data);
            }).catch(error => { if (isValid(view, true)) view.fail(error); });
            await SceneFlow.instance.enter('battle', state => { if (isValid(view, true)) view.progress(state.progress); });
        } catch (error) {
            GameApp.instance.abandonBattle();
            handedOffMatch?.release();
            this.disposeMatching();
            if (!isValid(this, true)) return;
            this.busy = false;
            if (this.middle) this.middle.setEnabled(true);
            if (this.battleButton) this.battleButton.interactable = true;
            this.navigationBusy?.(false);
            console.error('[Home] battle load failed', error);
            AudioService.playMusic(AUDIO_CLIPS.musicMenu);
            this.report?.(`战斗加载失败，可再次点击开始战斗重试：${String(error)}`);
        } finally {
            if (needsDownload) waiting?.(false);
        }
    }
    private disposeMatching(): void {
        if (this.matching && isValid(this.matching, true)) this.matching.destroy();
        this.matching = undefined; this.matchResources?.dispose(); this.matchResources = undefined;
    }
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true; this.meritGeneration++;
        this.middle = undefined;
        this.profileOff?.(); this.profileOff = undefined;
        if (this.battleButton && isValid(this.battleButton.node, true)) {
            this.battleButton.node.off(Button.EventType.CLICK, this.onBattleButtonClick, this);
        }
        this.battleButton = undefined;
        if (this.sidebarButton && isValid(this.sidebarButton.node, true)) {
            this.sidebarButton.node.off(Button.EventType.CLICK, this.onSidebarButtonClick, this);
        }
        this.sidebarButton = undefined;
        if (this.wheelButton && isValid(this.wheelButton.node, true)) {
            this.wheelButton.node.off(Button.EventType.CLICK, this.onWheelButtonClick, this);
        }
        this.wheelButton = undefined;
        const playerInfo = this.playerInfo; this.playerInfo = undefined;
        if (playerInfo && isValid(playerInfo, true)) playerInfo.dispose();
        const settings = this.settings; this.settings = undefined;
        settings?.dispose();
        const rewards = this.rewards; this.rewards = undefined;
        rewards?.dispose();
        this.disposeMatching();
    }
    onDestroy(): void { this.dispose(); super.onDestroy(); }
}
