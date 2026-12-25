import { BattleHUDView } from './presentation/BattleHUDView';
import { GameTables } from '../../model/config/GameTables';
import type { AIRuntime } from '../../model/config/GameTables';
import { MatchView } from './presentation/MatchView';
import { MatchOverlayHandoff } from './MatchOverlayHandoff';
import { VSView } from './presentation/VSView';
import { BATTLE_VISUAL_SCALE } from '../../model/config/BattleVisualScale';
import { BattleSettlementView } from './presentation/BattleSettlementView';
import { RoundSettlementView } from './presentation/RoundSettlementView';
import { BattlePauseView } from './presentation/BattlePauseView';
import { createBattleMatch, matchSearchWait, MATCH_TIMING } from '../../model/battle/BattleMatch';
import type { BattleMatch } from '../../model/battle/BattleMatch';
import { HERO_ICON_PATHS } from '../../model/hero/HeroPortraits';
import {
    BATTLE_PAUSE_PREFAB_PATH, BUFFER_FLAG_SPINE_PATH, MATCH_SPINE_PATH, ROUND_SETTLEMENT_PREFAB_PATH,
    SETTLEMENT_ART_PATHS, SETTLEMENT_PREFAB_PATH, SETTLEMENT_SPINE_PATH, battleMapById
} from './BattleContent';
import { TEAM_COLORS } from '../../ui/theme/BattleTheme';
import { CombatRunner } from './combat/CombatRunner';
import { BattleSession, MAX_PLAYER_TIMEOUTS, TURN_DURATION_SECONDS } from './BattleSession';
import type { BattleMode as Mode } from './BattleSession';
import { DeploymentController, type BotPlanTask, type DeploymentPlan } from './deployment/DeploymentController';
import { ResourceScope } from '../../core/ResourceScope';
import { BUNDLES } from '../../core/Bundles';
import { createBattleConfig } from '../../model/battle/BattleConfig';
import {
    _decorator, Component, Node, Label, Graphics, Color, Prefab, EffectAsset,
    instantiate, isValid, PhysicsSystem2D, Vec2, Vec3, UITransform, BoxCollider2D, PolygonCollider2D, Camera, Canvas, game, Game, Collider2D, Contact2DType, IPhysics2DContact, sys, SpriteFrame, sp,
    UIOpacity, tween, Tween,
} from 'cc';
import { BattleWorldView } from './presentation/BattleWorldView';
import { arenaEdges, bonusAt, configureArenaFromRails, RailRect, Deployment, DEPLOYABLE_HERO_IDS, HeroId, HEROES, HERO_IDS, Point, RULES, Team, distance } from '../../model/config/PrototypeConfig';
import { TokenBody } from './physics/TokenBody';
import { shotFromDrag, guidePath, Shot, clampedPull, canEnterArena, shotWaitLimit } from '../../model/battle/ThrowMath';
import { ThrowInput } from './deployment/ThrowInput';
import { planBotShot, planBotShotSteps } from './ai/BotDeployer';
import { CombatModel, AttackEvent } from '../../model/battle/CombatModel';
import {
    BattleSeries, defaultDraftSlotUnlocks, defaultFreeDraftRerolls, livesBeforeRound, ROUND_SETTLEMENT_DELAY,
    seriesWinsRequired,
} from '../../model/battle/BattleSeries';
import { UnitView } from './presentation/UnitView';
import { BattleCamera } from './camera/BattleCamera';
import { SlingshotView } from './presentation/SlingshotView';
import { GameApp, type FinishMatchResult } from '../GameApp';
import { SceneFlow } from '../SceneFlow';
import { BATTLE_READY_EVENT } from '../StartupFlow';
import { canUseRewardedAd } from '../../sdk/Platform';
import { GravityManager } from '../../sdk/GravityManager';
import { loadPlayerAvatars } from '../../ui/common/PlayerUIAssets';
import { StartupTrace } from '../../core/StartupTrace';
import { BattleTuningStore, currentTuning } from '../../model/battle/BattleTuning';
import { DeploymentBudget } from '../../model/battle/DeploymentBudget';
import { STARTER_LINEUP, deploymentTroopCount } from '../../model/hero/HeroProgress';
import { BattleHandPanel, type DraftRewardKind } from './presentation/BattleHandPanel';
import { redHeroRevealCount } from './presentation/HeroDeckView';
import type { BattleCardFrames } from './presentation/BattleCardView';
import { BattleMapView } from './presentation/BattleMapView';
import { TroopAssets } from './presentation/TroopAssets';
import { TroopSpineView } from './presentation/TroopSpineView';
import { ArrowProjectiles } from './presentation/ArrowProjectiles';
import { AimGuideView } from './presentation/AimGuideView';
import { DeploymentEffects } from './presentation/DeploymentEffects';
import { NewbieGuideView } from './tutorial/NewbieGuideView';
import { RemoteContentPrewarm } from './tutorial/RemotePrewarm';
import { DEBUG } from 'cc/env';
import { GM_VISIBLE } from '../../core/Gm';
import { AudioService } from '../../audio/AudioService';
import { AUDIO_CLIPS } from '../../audio/AudioCatalog';
import { ToastService } from '../../ui/common/ToastService';
const { ccclass } = _decorator;
interface Effect extends AttackEvent { life: number }
const MATCH_FADE_SECONDS = .18;
const PLAYER_ACTION_POINT_ROUND_STEP = 2;
const UNIT_PREWARM_BUDGET_MS = 4;
const UNIT_PREWARM_X = -10000;
const UNIT_PREWARM_Y = -10000;
type TutorialStep = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

@ccclass('MatchController')
export class MatchController extends Component {
    private combatRunner = new CombatRunner(() => this.clock());
    private session = new BattleSession();
    private series = new BattleSeries();
    private deploymentFlow = new DeploymentController(this.session, {
        clearAim: reset => this.clearAim(reset), cameraMoving: () => !!this.camera?.moving,
        updateIngress: () => this.updateTokenIngress(), pullLimit: () => this.pullLimit(), aim: (dx, dy) => this.aim(dx, dy),
        finishShot: () => this.finishShot(), beginCombat: () => this.beginCombat(), frame: stage => this.camera?.frame(stage),
        spawnPoint: () => this.spawnPoint(), spawnToken: (team, hero, point, live) => this.spawnToken(team, hero, point, live),
        createBotPlan: (available, usedHeroes) => this.createBotPlan(available, usedHeroes), label: (key, value) => this.label(key, value),
        toast: message => ToastService.show(message), refreshHud: () => this.refreshHud(),
        cancelInput: () => this.throwInput?.cancel(), blocked: () => this.paused || this.gmVisible,
        introReady: () => this.hud.introReady,
        turnClockEnabled: () => !GameApp.instance.isTutorialBattle,
        clockPaused: () => this.session.cardSelectionAdPending,
        launch: (token, shot) => {
            this.scheduleTutorialExplanation();
            AudioService.play('slingRelease', .7, 90);
            this.sling().release(); this.camera?.frame('flight'); token.node.setParent(this.tokenRoot, true); token.launch(shot.vx, shot.vy);
        },
        reinforce: point => {
            // One readable reveal accent even when several bases reinforce together.
            AudioService.play('cardUncover', .58, 120);
            AudioService.play('increaseNumber', 1, 120);
            this.deploymentFx?.reinforce(point);
        },
        prepareTurn: () => this.prepareTurn(), snapshot: () => this.getSnapshot(),
        shotSettled: () => { },
        turnCountdown: (team, remaining, total) => this.updateTurnCountdown(team, remaining, total),
        hideTurnCountdown: () => this.hideTurnCountdown(),
        onPlayerTimeout: () => this.handlePlayerTimeout(),
    });
    private static tuningStore?: BattleTuningStore;
    private resources?: ResourceScope;

    /** Production builds exclude the developer tuning prefab. */
    private get gmVisible(): boolean { return false; }
    private world!: BattleWorldView;
    private hud!: BattleHUDView;
    private board!: Node;
    private mapView?: BattleMapView;
    private initialMapReady = false;

    private tokenRoot!: Node;
    private launchRoot!: Node;
    private unitRoot!: Node;
    private tokenPrefab!: Prefab;
    private unitPrefab!: Prefab;
    private aimGuide!: AimGuideView;
    private troopAssets = new TroopAssets();
    private arrows?: ArrowProjectiles;
    private deploymentFx?: DeploymentEffects;
    private throwInput?: ThrowInput;
    private camera?: BattleCamera;
    private redDeckCameraBaseHeight = 1;

    private views = new Map<number, UnitView>();
    private unitViewPools = new Map<HeroId, UnitView[]>();
    private depthScratch: UnitView[] = [];
    private depthSortElapsed = 0;
    private static readonly DEPTH_SORT_INTERVAL = 1 / 15;
    private effectColor = new Color();
    private model: CombatModel | null = null;
    private effects: Effect[] = [];

    private enemyAI?: Readonly<AIRuntime>;
    private battleDifficulty?: Readonly<AIRuntime>;
    private levels: Partial<Record<HeroId, number>> = {};
    private hand?: BattleHandPanel;
    private redHeroOrder: HeroId[] = [];

    private serial = 0;
    private collisions = 0;
    private wallHits = 0;
    private power = 0;

    private paused = false;
    private fast = false;
    private revision = 0;
    private loaded = false;
    private leaving = false;
    private hudCamera?: Camera;
    private hudClearFlags = 7;
    private hudVisibility = 0;
    private previousCollisionMasks: number[] = [];
    private previousMaxSubSteps?: number;
    private hudElapsed = 0;
    private hadEffects = false;
    private clock(): number { return globalThis.performance?.now?.() ?? Date.now(); }
    private metricsStartedAt = 0;
    private interactiveAt?: number;
    private frameSamples = 0;
    private lastFrameMs = 0;
    private averageFrameMs = 0;
    private maxFrameMs = 0;
    private matching?: MatchView;
    private settlement?: BattleSettlementView;
    private match?: BattleMatch;
    private avatars: readonly SpriteFrame[] = [];
    private roundSettlement?: RoundSettlementView;
    private roundPresentationSerial = 0;
    private seriesFinalized = false;
    private battlePause?: BattlePauseView;
    private matchStage = 'matching';
    private lastDrawSoundPoint?: Point;
    private tutorialGuide?: NewbieGuideView;
    private tutorialStep: TutorialStep | 'none' | 'done' = 'none';
    private tutorialShown = 0;
    private tutorialSlingHidden = false;
    private tutorialExplanationTimer?: () => void;
    private readonly beginNextRound = (): void => {
        if (!this.loaded || this.leaving || this.seriesFinalized || this.session.phase !== 'result') return;
        this.reset('battle', true);
    };

    async start(): Promise<void> {
        this.metricsStartedAt = this.clock();
        try {
            if (DEBUG && !MatchController.tuningStore) {
                MatchController.tuningStore = new BattleTuningStore(sys.localStorage);
                MatchController.tuningStore.restore();
            }
            const world = this.node.getChildByName('BattleWorld');
            const hudView = this.node.getChildByName('BattleHUD')?.getComponent(BattleHUDView);
            if (!world || !hudView) throw new Error('BattleView requires BattleWorld and BattleHUD/BattleHUDView');
            this.hud = hudView; this.world = world.getComponent(BattleWorldView)!;
            if (!this.world) throw new Error('BattleWorld requires BattleWorldView');
            this.board = this.world.board; this.tokenRoot = this.world.tokens; this.unitRoot = this.world.units;
            this.launchRoot = this.board.getChildByName('ActorLayer')!;
            if (!this.launchRoot) throw new Error('ActorLayer missing on BoardRoot');
            // Editor composition guides are replaced by the selected hero's moving base.
            for (const team of [0, 1] as const) {
                const guide = this.world.slingshot(team).node.getChildByName('board');
                if (guide) guide.active = false;
            }
            this.hud.node.active = false; this.world.camera.enabled = false;
            this.configureBoard();
            this.mapView = this.board.getComponent(BattleMapView) ?? undefined;
            if (!this.mapView) throw new Error('BattleMapView missing on BoardRoot');
            this.camera = new BattleCamera(this.world.camera);
            this.redDeckCameraBaseHeight = Math.max(1, this.world.camera.orthoHeight);
            this.hudCamera = this.node.parent!.getComponent(Canvas)!.cameraComponent!;
            this.hudClearFlags = this.hudCamera.clearFlags; this.hudVisibility = this.hudCamera.visibility;
            this.hudCamera.clearFlags = Camera.ClearFlag.DEPTH_ONLY; this.hudCamera.visibility = 1 << 25;
            const physics = PhysicsSystem2D.instance;
            // Default tokens hit every wall; only a newly launched outside token ignores end rails.
            this.previousCollisionMasks = [1, 2, 4].map(group => physics.collisionMatrix[group]);
            physics.collisionMatrix[1] = 7; physics.collisionMatrix[2] = 1; physics.collisionMatrix[4] = 5;
            for (const collider of this.board.getComponentsInChildren(Collider2D)) collider.group = collider.group;
            physics.enable = true; physics.gravity = new Vec2(0, 0); physics.fixedTimeStep = RULES.physicsStep;
            // Catch up at most the same 0.1s that the turn clock accepts, including on slower devices.
            this.previousMaxSubSteps = physics.maxSubSteps;
            physics.maxSubSteps = Math.max(6, physics.maxSubSteps);
            const app = GameApp.instance;
            await app.initialize();
            if (!isValid(this, true) || this.leaving) return;
            const tutorialBattle = app.isTutorialBattle;
            const battleKind = app.currentBattleKind;
            const seriesMaxLives = seriesWinsRequired(battleKind);
            this.matchStage = 'matching';
            const resources = this.resources = SceneFlow.instance.resourcesFor('battle');
            await this.loadTutorialGuide(resources);
            if (!isValid(this, true) || this.leaving) return;
            if (tutorialBattle) {
                this.tutorialStep = 1;
                this.tutorialShown = 0;
                this.tutorialSlingHidden = false;
            }
            await app.prepareSession();
            const cloudBattle = app.battleStart;
            if (!cloudBattle) throw new Error('缺少服务端对局信息，请返回大厅重新匹配');
            const difficulty = cloudBattle.difficulty;
            if (!difficulty) throw new Error('服务端对局难度缺失');
            const actionConfig = GameTables.current.ai[difficulty.difficultyId];
            const actionPointField = battleKind === 'peak' ? 'challenge_action_point' : 'action_point';
            const playerActionPoints = actionConfig?.[actionPointField]
                ?? (battleKind === 'peak' ? difficulty.challengeActionPoint : difficulty.actionPoint)
                ?? RULES.actionPoints;
            const normalPools = (difficulty.heroPools ?? []).map(pool => pool.join('|'));
            const challengePools = (difficulty.challengeHeroPools ?? []).map(pool => pool.join('|'));
            this.battleDifficulty = Object.freeze({
                enemy_hero_level: difficulty.enemyHeroLevel,
                hero_pool_1: normalPools[0] ?? actionConfig?.hero_pool_1 ?? '',
                hero_pool_2: normalPools[1] ?? actionConfig?.hero_pool_2 ?? '',
                hero_pool_3: normalPools[2] ?? actionConfig?.hero_pool_3 ?? '',
                challenge_hero_pool_1: challengePools[0] ?? actionConfig?.challenge_hero_pool_1 ?? '',
                challenge_hero_pool_2: challengePools[1] ?? actionConfig?.challenge_hero_pool_2 ?? '',
                challenge_hero_pool_3: challengePools[2] ?? actionConfig?.challenge_hero_pool_3 ?? '',
                challenge_hero_pool_4: challengePools[3] ?? actionConfig?.challenge_hero_pool_4 ?? '',
                challenge_hero_pool_5: challengePools[4] ?? actionConfig?.challenge_hero_pool_5 ?? '',
                aim_error_deg: difficulty.aimErrorDeg,
                power_error_ratio: difficulty.powerErrorRatio,
                zone_base: difficulty.zoneBase,
                zone_bonus_points: difficulty.zoneBonusPoints,
                contest_zone_bonus: difficulty.contestZoneBonus,
                displace_enemy_weight: difficulty.displaceEnemyWeight,
                action_point: playerActionPoints,
            });
            const match = app.battleMatch ?? (app.battleMatch = createBattleMatch(Math.random, Date.now(), app.profile));
            if (tutorialBattle) match.red = { nickname: '新手训练师', avatar: 2 };
            const mapDefinition = battleMapById(tutorialBattle ? 'map_1_1' : cloudBattle.map.mapId);
            const bufferFlagLoad = resources.load(
                mapDefinition.bundle, BUFFER_FLAG_SPINE_PATH, sp.SkeletonData, undefined, 'critical');
            const [mapPrefab, highlightEffect, aimOutlineEffect, bufferFlagSpine] = await Promise.all([
                resources.load(mapDefinition.bundle, mapDefinition.path, Prefab, undefined, 'critical'),
                resources.load(BUNDLES.battleRuntime, 'materials/buffer-highlight', EffectAsset, undefined, 'normal'),
                resources.load(BUNDLES.battleRuntime, 'materials/map-aim-outline', EffectAsset, undefined, 'normal'),
                bufferFlagLoad,
            ]);
            if (!isValid(this, true) || this.leaving) return;
            const mapRoot = this.world.installMap(mapPrefab as Prefab);
            const mapZones = mapRoot.getChildByName('ZoneLayer');
            if (!mapZones) throw new Error(`${mapDefinition.id} requires ZoneLayer`);
            this.mapView.bind(mapDefinition.id, mapZones, highlightEffect as EffectAsset, aimOutlineEffect as EffectAsset,
                bufferFlagSpine as sp.SkeletonData);
            // Fixed map prefabs are the visual and gameplay source of truth.
            this.mapView.randomizeZones = false;
            this.mapView.layoutSeed = 0;
            this.session.mapId = mapDefinition.id;
            // Finish the map before the first render, including while troop assets are loading.
            this.session.zones = this.mapView.layout(this.board);
            this.session.obstacles = this.mapView.obstacles;
            this.initialMapReady = true;
            // Keep the tutorial map visible while the remaining battle assets load and
            // VS plays, so the transition never falls back to the canvas clear color.
            if (tutorialBattle) {
                this.camera?.frame('overview', 0);
                this.world.camera.enabled = true;
            }
            const matchAnimation = resources.load(BUNDLES.battleRuntime, MATCH_SPINE_PATH, sp.SkeletonData, undefined, 'normal');
            const [matchPrefab, avatars] = await Promise.all([
                resources.load(BUNDLES.battleRuntime, 'prefabs/MatchView', Prefab, undefined, 'critical'),
                loadPlayerAvatars(resources, 'critical'),
            ]);
            if (!isValid(this, true) || this.leaving) return;
            this.match = match; this.avatars = avatars as SpriteFrame[];
            if (tutorialBattle) match.startedAt = Date.now();
            const matchNode = instantiate(matchPrefab);
            this.setUILayer(matchNode); this.node.addChild(matchNode);
            this.matching = matchNode.getComponent(MatchView)!;
            if (!this.matching) throw new Error('MatchView requires MatchView component');
            this.matching.initialize(match, this.avatars as SpriteFrame[], () => { void this.returnHome(); }, battleKind);
            void MatchOverlayHandoff.dismissAfterSceneRender();
            game.emit(BATTLE_READY_EVENT, true);
            // Defer battle input until both real assets and the transition animation are ready.
            void matchAnimation.then(data => {
                if (isValid(this.matching, true)) this.matching!.animate(data, battleKind);
            }).catch(() => { });
            let handPrefab: Prefab, cardPrefab: Prefab, heroBasePrefab: Prefab, heroRedBasePrefab: Prefab;
            let vsPrefab: Prefab, arrowPrefab: Prefab;
            let pausePrefab: Prefab, roundSettlementPrefab: Prefab, settlementPrefab: Prefab, rewardCardPrefab: Prefab;
            let blueLine: SpriteFrame, redLine: SpriteFrame;
            let settlementData: sp.SkeletonData, victoryArt: SpriteFrame, failureArt: SpriteFrame;
            [this.tokenPrefab, this.unitPrefab, handPrefab, cardPrefab, heroBasePrefab, heroRedBasePrefab,
                vsPrefab, arrowPrefab, blueLine, redLine,
                pausePrefab, roundSettlementPrefab, settlementPrefab, rewardCardPrefab,
                settlementData, victoryArt, failureArt] = await Promise.all([
                    resources.load(BUNDLES.battleRuntime, 'prefabs/HeroToken', Prefab, undefined, 'critical'),
                    resources.load(BUNDLES.battleRuntime, 'prefabs/Unit', Prefab, undefined, 'critical'),
                    resources.load(BUNDLES.battleRuntime, 'prefabs/BattleHand', Prefab, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, 'prefabs/BattleCard', Prefab, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, 'prefabs/HeroBase', Prefab, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, 'prefabs/HeroRedBase', Prefab, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, 'prefabs/VSView', Prefab, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, 'prefabs/ArrowProjectile', Prefab, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, 'textures/ui/blue_line/spriteFrame', SpriteFrame, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, 'textures/ui/red_line/spriteFrame', SpriteFrame, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, BATTLE_PAUSE_PREFAB_PATH, Prefab, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, ROUND_SETTLEMENT_PREFAB_PATH, Prefab, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, SETTLEMENT_PREFAB_PATH, Prefab, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, 'prefabs/RewardCard', Prefab, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, SETTLEMENT_SPINE_PATH, sp.SkeletonData, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, SETTLEMENT_ART_PATHS.victory, SpriteFrame, undefined, 'normal'),
                    resources.load(BUNDLES.battleRuntime, SETTLEMENT_ART_PATHS.failure, SpriteFrame, undefined, 'normal'),
                ]);
            if (!isValid(this, true) || this.leaving) return;
            const pauseRoot = instantiate(pausePrefab);
            this.setUILayer(pauseRoot);
            this.hud.node.addChild(pauseRoot);
            this.battlePause = pauseRoot.getComponent(BattlePauseView) ?? pauseRoot.addComponent(BattlePauseView);
            this.battlePause.initialize(() => {
                this.battlePause?.hide();
                void this.returnHome();
            });
            const roundRoot = instantiate(roundSettlementPrefab);
            this.setUILayer(roundRoot);
            this.hud.node.addChild(roundRoot);
            this.roundSettlement = roundRoot.getComponent(RoundSettlementView) ?? roundRoot.addComponent(RoundSettlementView);
            this.roundSettlement.initialize();
            const settlementRoot = instantiate(settlementPrefab);
            this.setUILayer(settlementRoot);
            this.hud.node.addChild(settlementRoot);
            settlementRoot.active = false;
            this.settlement = settlementRoot.getComponent(BattleSettlementView) ?? undefined;
            if (!this.settlement) {
                settlementRoot.destroy();
                throw new Error('BattleSettlement requires BattleSettlementView');
            }
            this.settlement.initialize(settlementData, victoryArt, failureArt, rewardCardPrefab);
            this.aimGuide = new AimGuideView(this.world.aim, blueLine, redLine);
            const icons: Partial<Record<HeroId, SpriteFrame>> = {};
            await Promise.all([this.troopAssets.load(resources, app.battleHeroIds), ...app.battleHeroIds.map(async id => {
                const path = HERO_ICON_PATHS[id];
                if (!path) return;
                try {
                    icons[id] = await resources.load(BUNDLES.heroes, path, SpriteFrame, undefined, 'normal');
                } catch (error) {
                    console.warn(`[Battle] portrait unavailable for ${id}; using card fallback`, error);
                }
            })]);
            const loadedFrames = await Promise.all(([1, 2, 3, 4] as const).map(frame =>
                resources.load(BUNDLES.battleRuntime, `textures/card/card_${frame}/spriteFrame`,
                    SpriteFrame, undefined, 'normal')));
            if (!isValid(this, true) || this.leaving) return;
            const cardFrames: BattleCardFrames = {
                1: loadedFrames[0], 2: loadedFrames[1], 3: loadedFrames[2], 4: loadedFrames[3],
            };
            this.world.slingshot(0).bind(this.troopAssets.launchers[0]);
            this.world.slingshot(1).bind(this.troopAssets.launchers[1]);
            this.arrows = new ArrowProjectiles(this.world.effects, arrowPrefab, this.troopAssets);
            this.deploymentFx = new DeploymentEffects(this.world.effects, this.troopAssets);
            this.hud.initialize(match, () => { void this.openBattlePause(); },
                winner => this.forceRoundWinner(winner), !tutorialBattle, seriesMaxLives);
            this.world.selectedHeroCarousel.initialize(
                heroBasePrefab,
                icons,
                index => this.switchSelectedCard(index),
            );
            this.world.redHeroDeck.initialize(heroRedBasePrefab, icons);
            const hud = this.hud.node;
            const handRoot = instantiate(handPrefab); this.setUILayer(handRoot); hud.addChild(handRoot);
            this.hand = handRoot.getComponent(BattleHandPanel) ?? undefined;
            if (!this.hand) throw new Error('BattleHand requires BattleHandPanel');
            this.hand.initialize({
                selectCandidate: hero => this.selectDraftCandidate(hero),
                watchRewarded: (action, cardIndex) => this.watchDraftReward(action, cardIndex),
                freeReroll: () => this.useFreeDraftReroll(),
                startBattle: () => this.finishCardSelection(false),
            }, cardPrefab, icons, cardFrames);
            // refreshHud owns visibility; keep the authored panel hidden during VS and round intros.
            handRoot.active = false;
            // Presentation overlays are created before the hand for parallel loading, then
            // moved above it so their full-screen blockers render over every battle control.
            for (const overlay of [pauseRoot, roundRoot, settlementRoot]) overlay.setSiblingIndex(this.hud.node.children.length - 1);
            if (!isValid(this, true) || this.leaving) return;
            this.throwInput = new ThrowInput(this.board,
                p => this.session.phase === 'ready' && this.session.pending && distance(p, this.session.pending.node.position) < 74
                    ? { x: this.session.pending.node.position.x, y: this.session.pending.node.position.y } : null,
                (dx, dy) => this.aim(dx, dy), (dx, dy) => this.release(dx, dy), () => this.clearAim(), this.camera.camera, this.node,
                () => {
                    this.mapView?.setAimPreview(true);
                });
            game.on(Game.EVENT_HIDE, this.onHide, this); game.on(Game.EVENT_SHOW, this.onShow, this);
            if (!GM_VISIBLE) {
                const debugButton = hud.getChildByName('OpenHeroBattleGM');
                if (debugButton) debugButton.active = false;
            }
            const animation = await matchAnimation;
            this.matching.progress(1);
            const searchWait = matchSearchWait(match.startedAt);
            if (searchWait > 0) await new Promise<void>(resolve => this.scheduleOnce(resolve, searchWait));
            if (!isValid(this, true) || this.leaving) return;
            this.matching.lockOpponent();
            AudioService.play('playerFound', .62, 0);
            console.info(`[Battle] matched opponent: ${match.red.nickname}`);
            await new Promise<void>(resolve => this.scheduleOnce(resolve, MATCH_TIMING.lock));
            if (!isValid(this, true) || this.leaving) return;
            // Loading and matchmaking stay at the 30fps lobby cadence. Raise the
            // frame rate only when the animated battle presentation becomes visible.
            game.frameRate = 60;
            const vsNode = instantiate(vsPrefab); this.setUILayer(vsNode); this.node.addChild(vsNode);
            const vsOpacity = vsNode.getComponent(UIOpacity) ?? vsNode.addComponent(UIOpacity);
            vsOpacity.opacity = 0;
            this.matchStage = 'vs';
            console.info(`[Battle] VS visible (${Math.round(this.clock() - this.metricsStartedAt)}ms)`);
            const vs = vsNode.getComponent(VSView);
            if (!vs) throw new Error('VSView requires VSView component');
            vs.prepare(match, avatars as SpriteFrame[], battleKind);
            await this.fadeUIOpacity(vsOpacity, 255, MATCH_FADE_SECONDS);
            if (!isValid(this, true) || this.leaving) return;
            matchNode.active = false;
            await vs.play(animation);
            if (!isValid(this, true) || this.leaving) return;
            this.matchStage = 'battle'; this.hud.node.active = true; this.world.camera.enabled = true;
            await this.fadeUIOpacity(vsOpacity, 0, MATCH_FADE_SECONDS);
            if (!isValid(this, true) || this.leaving) return;
            vsNode.destroy(); matchNode.destroy(); this.matching = undefined;
            this.loaded = true;
            this.series.setWinsRequired(seriesMaxLives);
            this.reset('battle');
            if (tutorialBattle) {
                this.hud.hideRoundTurn();
            }
            this.interactiveAt = this.clock();
            StartupTrace.mark('battle-interactive');
            if (tutorialBattle) StartupTrace.mark('tutorial-interactive');
            // Combat audio is remote; warm it only after the battle is interactive.
            AudioService.preloadCombat();
            if (tutorialBattle) {
                console.info(`[Battle] tutorial interactive (${Math.round(this.clock() - this.metricsStartedAt)}ms), starting silent content prewarm`);
                RemoteContentPrewarm.start(app);
            }
            // An explicit inspection surface for automated acceptance; it invokes the same gameplay paths.
            if (DEBUG) {
                (globalThis as any).__runePrototype = {
                    snapshot: () => this.getSnapshot(), metrics: () => this.getMetrics(), reset: (mode: Mode) => this.reset(mode),
                    aim: (dx: number, dy: number) => this.aim(dx, dy), clearAim: () => this.clearAim(),
                    shoot: (dx: number, dy: number) => this.release(dx, dy),
                    select: (hero: HeroId) => this.selectHero(hero),
                    selectCandidate: (hero: HeroId) => this.deploymentFlow.selectCardCandidate(hero),
                    startCardBattle: () => this.finishCardSelection(),
                    expireTurn: () => { this.session.turnRemaining = 0; },
                    forceWin: (team: Team) => this.forceRoundWinner(team),
                    returnHome: () => { void this.returnHome(); },
                };
                console.info('[Battle] ready: Box2D, 750×1334', JSON.stringify(this.getMetrics()));
            }
        } catch (error) {
            game.emit(BATTLE_READY_EVENT, false);
            if (!isValid(this, true) || this.leaving) return;
            MatchOverlayHandoff.release();
            this.troopAssets.destroy();
            console.error('[Prototype] startup failed', error);
            this.matching?.fail(error);
            if (this.hud) {
                this.hud.initialize(GameApp.instance.battleMatch ?? createBattleMatch(),
                    () => { void this.returnHome(); }, undefined, !GameApp.instance.isTutorialBattle,
                    seriesWinsRequired(GameApp.instance.currentBattleKind));
                this.hud.node.active = true; this.label('status', `启动失败：${String(error)}`);
            }
        }
    }

    private openBattlePause(): void {
        if (GameApp.instance.isTutorialBattle || !this.loaded || this.leaving || this.session.phase === 'result') return;
        this.battlePause?.show();
    }

    private fadeUIOpacity(opacity: UIOpacity, value: number, seconds: number): Promise<void> {
        Tween.stopAllByTarget(opacity);
        return new Promise(resolve => {
            tween(opacity)
                .to(seconds, { opacity: value }, { easing: 'sineInOut' })
                .call(() => resolve())
                .start();
        });
    }

    private async loadTutorialGuide(resources: ResourceScope): Promise<void> {
        const app = GameApp.instance;
        if (!app.isTutorialBattle || this.tutorialGuide) return;
        const [guidePrefab, maskPrefab, handData, fingerData] = await Promise.all([
            resources.load(BUNDLES.battleRuntime, 'prefabs/tutorial/guide/NewbieGuide', Prefab, undefined, 'critical'),
            resources.load(BUNDLES.battleRuntime, 'prefabs/tutorial/guide/MaskLayer', Prefab, undefined, 'critical'),
            resources.load(BUNDLES.battleRuntime, 'animations/tutorial/shou/UI_shou', sp.SkeletonData, undefined, 'critical'),
            resources.load(BUNDLES.battleRuntime, 'animations/tutorial/finger/nu_lanaaa', sp.SkeletonData, undefined, 'critical'),
        ]);
        if (!isValid(this, true) || this.leaving) return;
        const mask = instantiate(maskPrefab);
        this.setUILayer(mask);
        this.node.addChild(mask);
        const guide = instantiate(guidePrefab);
        this.setUILayer(guide);
        this.node.addChild(guide);
        const view = guide.addComponent(NewbieGuideView);
        view.initialize(mask, handData, fingerData);
        this.tutorialGuide = view;
    }

    private setTutorialStep(step: TutorialStep | 'done'): void {
        if (this.tutorialStep === step) return;
        this.tutorialStep = step;
        this.tutorialShown = 0;
        this.tutorialSlingHidden = false;
        this.cancelTutorialExplanation();
    }

    private hideTutorialSlingGuide(): void {
        if (!GameApp.instance.isTutorialBattle || this.tutorialStep !== 8 || this.tutorialSlingHidden) return;
        this.tutorialSlingHidden = true;
        this.tutorialGuide?.hideGuide();
    }

    private restoreTutorialSlingGuide(): void {
        if (!this.tutorialSlingHidden || this.tutorialStep !== 8 ||
            this.session.turn !== 0 || this.session.phase !== 'ready') return;
        this.tutorialSlingHidden = false;
        this.tutorialShown = 0;
        this.refreshTutorialGuide();
    }

    private scheduleTutorialExplanation(): void {
        if (!GameApp.instance.isTutorialBattle || this.tutorialStep !== 8 ||
            this.session.turn !== 0 || this.tutorialExplanationTimer) return;
        this.hideTutorialSlingGuide();
        const timer = (): void => {
            if (this.tutorialExplanationTimer !== timer) return;
            this.tutorialExplanationTimer = undefined;
            this.showTutorialGainExplanation();
        };
        this.tutorialExplanationTimer = timer;
        this.scheduleOnce(timer, 0.5);
    }

    private cancelTutorialExplanation(): void {
        if (!this.tutorialExplanationTimer) return;
        this.unschedule(this.tutorialExplanationTimer);
        this.tutorialExplanationTimer = undefined;
    }

    private showTutorialGainExplanation(): void {
        if (!GameApp.instance.isTutorialBattle || this.tutorialStep !== 8 ||
            this.leaving || !this.tutorialGuide) return;
        this.setTutorialStep(9);
        const sling = this.sling().node;
        this.tutorialGuide.showExplanation(8, 2, () => {
            if (this.tutorialStep !== 9) return;
            this.tutorialStep = 'done';
            this.tutorialShown = 0;
            this.tutorialSlingHidden = false;
        }, sling.getChildByName('shotSpine') ?? sling);
    }

    private finishTutorialGuide(): void {
        if (this.tutorialStep === 'done' || this.tutorialStep === 'none') return;
        this.cancelTutorialExplanation();
        this.tutorialSlingHidden = false;
        this.tutorialStep = 'done';
        this.tutorialShown = 0;
        this.tutorialGuide?.hideGuide();
    }

    private label(key: string, text: string): void {
        // Status/guide remain semantic state for diagnostics; the authored HUD owns presentation.
        if (key === 'status') this.hud.status(text);
    }

    reset(mode: Mode = this.session.mode, preserveSeries = false): void {
        if (!this.loaded || this.leaving || mode !== 'battle') return;
        this.unschedule(this.beginNextRound);
        this.roundPresentationSerial++;
        const tutorialBattle = GameApp.instance.isTutorialBattle;
        if (!preserveSeries) {
            this.series.reset(0);
            this.seriesFinalized = false;
            this.session.playerTimeouts = 0;
            this.session.draftCardUnlocks = defaultDraftSlotUnlocks(GameApp.instance.currentBattleKind);
            this.session.cardSelectionFreeRerollsRemaining =
                defaultFreeDraftRerolls(GameApp.instance.currentBattleKind);
        }
        const startingTeam = this.series.startingTeam;
        this.revision++; this.throwInput?.cancel(); this.camera?.frame('overview', 0);
        this.syncRedHeroDeckCamera();
        this.deploymentFlow.cancelPlanning();
        for (const token of this.session.tokens) { token.body.enabled = false; token.getComponent(Collider2D)!.enabled = false; token.node.destroy(); }
        this.session.tokens = []; this.session.pending = null;
        for (const view of this.views.values()) {
            if (!isValid(view.node, true)) continue;
            view.node.active = false;
            let pool = this.unitViewPools.get(view.heroId);
            if (!pool) { pool = []; this.unitViewPools.set(view.heroId, pool); }
            pool.push(view);
        }
        this.arrows?.clear();
        this.deploymentFx?.clear();
        this.combatRunner.simulationMs = 0; this.combatRunner.droppedSeconds = 0;
        PhysicsSystem2D.instance.enable = !this.paused && !this.gmVisible;
        this.views.clear(); this.model = null; this.effects = []; this.hadEffects = false; this.hudElapsed = 0;
        this.mapView?.clearHighlights();
        this.world.effectsGraphics.clear(); if (this.settlement) this.settlement.node.active = false;
        if (this.roundSettlement && isValid(this.roundSettlement, true)) this.roundSettlement.hide();
        const profile = GameApp.instance.heroes.snapshot();
        if (!this.battleDifficulty) {
            this.failRoundTransition(new Error('对局难度配置未初始化'));
            return;
        }
        const battleKind = GameApp.instance.currentBattleKind;
        this.enemyAI = this.battleDifficulty;
        this.levels = {};
        for (const id of HERO_IDS) this.levels[id] = tutorialBattle ? 1 : profile.heroes[id].level;
        const lineup = tutorialBattle ? STARTER_LINEUP : profile.lineup;
        const redLineup = tutorialBattle
            ? STARTER_LINEUP
            : GameTables.current.heroPool(this.enemyAI, battleKind, this.series.currentRound);
        this.redHeroOrder = [...redLineup];
        const blueActionPoints = this.enemyAI.action_point +
            Math.max(0, this.series.currentRound - 1) * PLAYER_ACTION_POINT_ROUND_STEP;
        this.session.budget = new DeploymentBudget(lineup, redLineup, [blueActionPoints, 0]);
        this.session.hand = []; this.session.enemyHand = [];
        this.session.draftCards = Array.from({ length: 6 }, () => null);
        this.session.draftCandidates = [];
        this.session.draftPickedCandidates = [];
        this.session.activeCardIndex = 0;
        this.session.cardSelectionAdPending = false;
        this.session.cardSelectionPointsClaimed = false;
        this.session.cardSelectionPointBonus = Math.floor(blueActionPoints / 2);
        this.session.blueDraftCostsCommitted = false;
        this.session.redPlayIndex = 0;
        this.session.mode = mode; this.session.turn = startingTeam; this.session.phase = 'overview'; this.session.timer = 0;
        AudioService.stopMusic();
        AudioService.play('roundStart', .68, 0);
        this.session.quiet = 0; this.combatRunner.accumulator = 0; this.serial = 0; this.collisions = 0; this.wallHits = 0;
        this.session.latestOutcome = ''; this.session.lastShot = null; this.session.selected = null; this.session.lastBotPlan = null;
        // Reuse the first prepared map; random layouts must not roll again after async loading.
        if (this.mapView && !this.initialMapReady) this.session.zones = this.mapView.layout(this.board);
        this.initialMapReady = false;
        this.hud.setSeriesLives(this.series.lives);
        // Introduce the round before drafting, then present the starting side only
        // after the player commits the draft and the normal battle flow resumes.
        this.hud.showRound(this.series.currentRound, startingTeam, false);
        this.world.selectedHeroCarousel.setSelectedCards([], 0, false);
        this.world.redHeroDeck.setCards([], 0, false);
        this.refreshHud();
        this.syncVisualSpeed();
    }

    private spawnToken(team: Team, hero: HeroId, point: Point, live: boolean): TokenBody {
        const node = instantiate(this.tokenPrefab);
        // Configure before activation: a waiting pouch token must never create then remove
        // Box2D fixtures in the same frame while broadphase pairs still reference them.
        node.active = false;
        this.setWorldLayer(node);
        node.name = `Token_${++this.serial}_${team}_${hero}`;
        node.setPosition(point.x, point.y); (live ? this.tokenRoot : this.launchRoot).addChild(node);
        const token = node.getComponent(TokenBody)!;
        token.zones = this.session.zones;
        token.level = team === 0 ? this.levels[hero] ?? 1 : this.enemyAI?.enemy_hero_level ?? 1;
        token.configure(this.serial, team, hero, live, this.troopAssets);
        if (!live) token.setMountAngle(team === 0 ? 0 : 180);
        token.getComponent(Collider2D)!.on(Contact2DType.BEGIN_CONTACT, this.onContact, this);
        token.getComponent(Collider2D)!.on(Contact2DType.PRE_SOLVE, this.onPreSolve, this);
        node.active = true;
        this.session.tokens.push(token);
        AudioService.play('tokenSpawn', .58, 90);
        return token;
    }

    private setUILayer(node: Node): void {
        node.layer = 1 << 25; node.children.forEach(child => this.setUILayer(child));
    }
    private setWorldLayer(node: Node): void {
        node.layer = this.board.layer; for (const child of node.children) this.setWorldLayer(child);
    }
    private configureBoard(): void {
        const rails = {} as Record<'left' | 'right' | 'top' | 'bottom', RailRect>;
        for (const [key, name] of [['left', 'RailLeft'], ['right', 'RailRight'], ['top', 'RailTop'], ['bottom', 'RailBottom']] as const) {
            const node = this.board.getChildByName(name);
            const collider = node?.getComponent(BoxCollider2D);
            if (!node || !collider) throw new Error(`Arena wall missing: ${name}`);
            if (!node.activeInHierarchy || !collider.enabledInHierarchy || Math.abs(node.angle % 360) > .001 || node.scale.x <= 0 || node.scale.y <= 0)
                throw new Error(`Arena wall must be active and axis aligned: ${name}`);
            rails[key] = {
                x: node.position.x + collider.offset.x * node.scale.x,
                y: node.position.y + collider.offset.y * node.scale.y,
                width: collider.size.width * node.scale.x, height: collider.size.height * node.scale.y
            };
            if (collider.restitution !== RULES.wallRestitution) {
                collider.restitution = RULES.wallRestitution; collider.apply();
            }
        }
        configureArenaFromRails(rails);
    }
    private applyBattleTuning(physicsChanged = true): void {
        // Includes inactive card slots and pooled lab units, without restarting their animations.
        for (const visual of this.world.node.getComponentsInChildren(TroopSpineView)) visual.applyDisplayScale();
        this.model?.setArrowFlightMultiplier(currentTuning().arrowFlightMultiplier);
        if (!physicsChanged) return;
        // The GM modal pauses physics before changing fixtures and cached contact materials.
        for (const token of this.session.tokens) if (token.isValid) token.applyTuning();
        for (const collider of this.board.getComponentsInChildren(BoxCollider2D)) {
            if (collider.restitution === RULES.wallRestitution) continue;
            collider.restitution = RULES.wallRestitution; collider.apply();
        }
        for (const collider of this.board.getComponentsInChildren(PolygonCollider2D)) {
            if (collider.restitution === RULES.wallRestitution) continue;
            collider.restitution = RULES.wallRestitution; collider.apply();
        }
        if (this.session.phase === 'settling') this.session.shotDeadline = this.session.timer + shotWaitLimit(this.movingSpeedEnvelope());
        if (this.session.mode === 'battle' && this.session.turn === 1 && this.session.pending && (this.session.phase === 'ai' || this.session.phase === 'framing')) {
            this.session.lastBotPlan = this.botPlan([this.session.pending.hero], this.session.budget.used[1]);
            this.session.timer = 0;
        }
    }
    private createBotPlan(available: HeroId[], usedHeroes: readonly HeroId[]): BotPlanTask {
        const sling = this.sling(), transform = this.board.getComponent(UITransform)!;
        const steps = planBotShotSteps(this.spawnPoint(), this.deployment(), available, this.session.turn, this.session.zones, {
            maxDrag: this.pullLimit(), constrain: pull => this.constrainedPull(pull.x, pull.y),
            origin: pull => {
                if (!sling.spineDriven) { const p = this.spawnPoint(); return { x: p.x - pull.x, y: p.y - pull.y }; }
                sling.aimPull(pull, this.pullLimit());
                return transform.convertToNodeSpaceAR(sling.mountedWorldPosition(this.tokenMountHeight));
            },
        }, this.enemyAI, Math.random, this.session.obstacles, usedHeroes);
        let finished = false;
        const restoreSling = (): void => {
            if (sling.isValid && sling.node?.isValid) sling.reset();
        };
        return {
            advance: (deadline: number): DeploymentPlan | null => {
                if (finished) return null;
                while (Date.now() < deadline) {
                    const step = steps.next();
                    if (step.done) {
                        finished = true;
                        restoreSling();
                        return step.value;
                    }
                }
                restoreSling();
                return null;
            },
            cancel: (): void => {
                if (finished) return;
                finished = true;
                restoreSling();
            },
        };
    }
    private botPlan(available: HeroId[], usedHeroes: readonly HeroId[] = []): Shot & { hero: HeroId } {
        const sling = this.sling(), transform = this.board.getComponent(UITransform)!;
        try {
            return planBotShot(this.spawnPoint(), this.deployment(), available, this.session.turn, this.session.zones, {
                maxDrag: this.pullLimit(), constrain: pull => this.constrainedPull(pull.x, pull.y),
                origin: pull => {
                    if (!sling.spineDriven) { const p = this.spawnPoint(); return { x: p.x - pull.x, y: p.y - pull.y }; }
                    sling.aimPull(pull, this.pullLimit());
                    return transform.convertToNodeSpaceAR(sling.mountedWorldPosition(this.tokenMountHeight));
                },
            }, this.enemyAI, Math.random, this.session.obstacles, usedHeroes);
        } finally { sling.reset(); }
    }
    private get tokenMountHeight(): number {
        return this.troopAssets.tokenBaseMountHeight(this.session.turn) * BATTLE_VISUAL_SCALE.tokenBase;
    }
    private spawnPoint(): Point {
        return this.board.getComponent(UITransform)!.convertToNodeSpaceAR(this.sling().mountedWorldPosition(this.tokenMountHeight, true));
    }
    private sling(): SlingshotView { return this.world.slingshot(this.session.turn); }
    private pullLimit(): number { return Math.min(RULES.maxDrag, this.sling().getComponent(UITransform)!.height); }
    private constrainedPull(dx: number, dy: number): Point {
        return clampedPull(dx, dy, this.session.turn, this.pullLimit(), this.sling().getComponent(UITransform)!.width / 2);
    }
    private pullToken(dx: number, dy: number): Point {
        const pull = this.constrainedPull(dx, dy);
        if (!this.session.pending) return pull;
        if (this.sling().spineDriven) {
            const world = this.sling().aimPull(pull, this.pullLimit());
            const transform = this.board.getComponent(UITransform)!;
            const socket = transform.convertToNodeSpaceAR(world);
            const point = transform.convertToNodeSpaceAR(this.sling().mountedWorldPosition(this.tokenMountHeight));
            this.session.pending.node.setPosition(point.x, point.y);
            this.session.pending.setMountAngle(Math.atan2(socket.x - point.x, point.y - socket.y) * 180 / Math.PI);
            return pull;
        }
        const anchor = this.spawnPoint();
        this.session.pending.node.setPosition(anchor.x - pull.x, anchor.y - pull.y);
        const world = this.board.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(anchor.x - pull.x, anchor.y - pull.y - this.tokenMountHeight * (this.session.turn === 0 ? 1 : -1)));
        this.sling().pull(this.sling().getComponent(UITransform)!.convertToNodeSpaceAR(world));
        return pull;
    }

    private prepareTurn(): void {
        return this.deploymentFlow.prepareTurn();
    }

    private updateTurnCountdown(team: Team, remaining: number, total: number): void {
        if (this.session.phase === 'card-selection') {
            this.hud.hideCountdown();
            this.hand?.setCountdown(remaining);
            this.updateRedHeroDeck(remaining);
            return;
        }
        this.hand?.hideCountdown();
        this.hud.countdown(team, remaining, total);
    }

    private hideTurnCountdown(): void {
        this.hud.hideCountdown();
        this.hand?.hideCountdown();
    }

    private updateRedHeroDeck(remaining: number): void {
        const elapsed = TURN_DURATION_SECONDS - remaining;
        const revealCount = redHeroRevealCount(elapsed, this.redHeroOrder.length);
        this.world.redHeroDeck.setCards(this.redHeroOrder, revealCount, true);
    }

    private refreshRedHeroDeck(): void {
        if (GameApp.instance.isTutorialBattle) {
            this.world.redHeroDeck.setCards([], 0, false);
            return;
        }
        if (this.session.phase === 'card-selection') {
            this.updateRedHeroDeck(this.session.turnRemaining);
            return;
        }
        const redOperating = this.session.turn === 1 &&
            (this.session.phase === 'framing' || this.session.phase === 'ai' ||
                this.session.phase === 'settling');
        if (!redOperating) {
            this.world.redHeroDeck.setCards([], 0, false);
            return;
        }
        const remaining = this.remainingRedHeroes();
        this.world.redHeroDeck.setCards(remaining, remaining.length, remaining.length > 0);
    }

    private remainingRedHeroes(): HeroId[] {
        const equipped = this.session.turn === 1 && this.session.pending ? 1 : 0;
        const consumed = Math.min(this.redHeroOrder.length, this.session.redPlayIndex + equipped);
        return this.redHeroOrder.slice(consumed);
    }

    private syncRedHeroDeckCamera(): void {
        const camera = this.camera?.camera;
        if (!camera || !this.world) return;
        const position = camera.node.position;
        const scale = camera.orthoHeight / Math.max(1, this.redDeckCameraBaseHeight);
        this.world.redHeroDeck.alignToCamera(position.x, position.y, scale);
    }

    private availableCards(): HeroId[] { return this.deploymentFlow.availableCards(); }
    private selectDraftCandidate(hero: HeroId): void {
        const tutorial = GameApp.instance.isTutorialBattle;
        const step = this.tutorialStep;
        if (tutorial && step !== 'none' && step !== 'done' && step >= 1 && step <= 6 &&
            step !== 1 && step !== 2 && step !== 5) return;
        const before = this.session.draftCards.filter(Boolean).length;
        this.deploymentFlow.selectCardCandidate(hero);
        if (this.session.draftCards.filter(Boolean).length === before) return;
        if (tutorial) {
            if (step === 1) this.setTutorialStep(2);
            else if (step === 2) this.setTutorialStep(3);
            else if (step === 5) this.setTutorialStep(6);
        }
        this.refreshHud();
    }

    private useFreeDraftReroll(): void {
        const rerolled = this.deploymentFlow.useFreeCardReroll();
        if (rerolled && GameApp.instance.isTutorialBattle && this.tutorialStep === 4) {
            this.setTutorialStep(5);
        }
        this.refreshHud();
    }

    private switchSelectedCard(index: number): void {
        const previous = this.session.activeCardIndex;
        this.deploymentFlow.selectHandIndex(index);
        if (this.session.activeCardIndex !== previous && GameApp.instance.isTutorialBattle &&
            this.tutorialStep === 7) {
            this.setTutorialStep(8);
        }
        this.refreshHud();
    }
    private finishCardSelection(autoSelect = true): void {
        if (this.session.phase !== 'card-selection' || this.session.cardSelectionAdPending) return;
        if (!autoSelect && !this.session.draftCards.some(Boolean)) {
            ToastService.show('请选择卡牌后开始战斗');
            return;
        }
        if (this.deploymentFlow.finishCardSelection(autoSelect)) {
            if (GameApp.instance.isTutorialBattle && this.session.turn === 0 && this.tutorialStep === 6) {
                this.setTutorialStep(7);
            }
            this.refreshHud();
        }
    }
    private async watchDraftReward(action: DraftRewardKind, cardIndex?: number): Promise<boolean> {
        if (this.session.phase !== 'card-selection' || this.session.cardSelectionAdPending) return false;
        if (GameApp.instance.isTutorialBattle && this.tutorialStep === 3 &&
            action === 'unlock' && cardIndex !== undefined) {
            const unlocked = this.deploymentFlow.unlockCardSelectionSlot(cardIndex);
            if (unlocked) this.setTutorialStep(4);
            this.refreshHud();
            return unlocked;
        }
        if (GameApp.instance.isTutorialBattle && this.tutorialStep === 4 && action === 'reroll') {
            this.deploymentFlow.rerollCardCandidates();
            this.setTutorialStep(5);
            this.refreshHud();
            return true;
        }
        this.session.cardSelectionAdPending = true;
        this.refreshHud();
        try {
            const completed = await GameApp.instance.showRewardedAd();
            if (completed && this.session.phase === 'card-selection') {
                if (action === 'points') {
                    this.deploymentFlow.addCardSelectionPoints();
                    this.session.cardSelectionPointsClaimed = true;
                }
                else if (action === 'reroll') this.deploymentFlow.rerollCardCandidates();
                else if (cardIndex !== undefined) this.deploymentFlow.unlockCardSelectionSlot(cardIndex);
            }
            return completed;
        } finally {
            this.session.cardSelectionAdPending = false;
            this.refreshHud();
        }
    }
    private selectHero(hero: HeroId): void {
        this.lastDrawSoundPoint = undefined;
        this.deploymentFlow.selectHero(hero);
    }
    private aim(dx: number, dy: number): void {
        if (!this.session.pending || (this.session.phase !== 'ready' && this.session.phase !== 'ai')) return;
        if (GameApp.instance.isTutorialBattle && this.tutorialStep === 8 &&
            this.session.turn === 0 && this.session.phase === 'ready') {
            this.hideTutorialSlingGuide();
        }
        const previous = this.lastDrawSoundPoint;
        const movement = previous ? Math.hypot(dx - previous.x, dy - previous.y) : Math.hypot(dx, dy);
        if (movement >= 8) {
            AudioService.play('slingDraw', .42, 850);
            this.lastDrawSoundPoint = { x: dx, y: dy };
        }
        this.clearAim(false, true);
        this.mapView?.setAimPreview(true);
        const pull = this.pullToken(dx, dy);
        const shot = shotFromDrag(pull.x, pull.y, this.session.turn, this.pullLimit());
        if (!shot) { this.label('guide', '向己方后方拉开；左右拖拽受角度限制，短拉松开取消'); return; }
        if (!canEnterArena(this.session.pending.node.position, shot)) {
            this.label('guide', '力度不足以进入抢区，请继续拉弓；也可在碰撞 GM 调整速度或阻尼'); return;
        }
        this.power = shot.power;
        // Predict the actual collision centre. The presenter alone extends the wall contact surface.
        const path = guidePath(this.session.pending.node.position, shot, RULES.tokenRadius, 2.2, this.session.obstacles);
        this.aimGuide.show(path, this.session.turn);
        this.drawPower();
        this.label('guide', `力度 ${Math.round(shot.power * 100)}% · 轨迹带包含障碍物与边墙反弹`);
    }
    private clearAim(resetPouch = true, keepMapPreview = false): void {
        if (!this.world) return;
        if (!keepMapPreview) this.mapView?.setAimPreview(false);
        if (resetPouch && this.session.pending) {
            const p = this.spawnPoint(); this.session.pending.node.setPosition(p.x, p.y);
            this.session.pending.setMountAngle(this.session.turn === 0 ? 0 : 180);
        }
        if (resetPouch) this.sling().reset();
        this.aimGuide?.clear(); this.power = 0; this.drawPower();
        if (resetPouch) this.restoreTutorialSlingGuide();
    }
    private drawPower(): void {
        // The authored HUD has no separate power bar; aim length already conveys pull strength.
    }

    private release(dx: number, dy: number): void {
        if (this.session.phase !== 'ready' || !this.session.pending || this.paused || this.gmVisible) return;
        this.lastDrawSoundPoint = undefined;
        const pull = this.pullToken(dx, dy);
        const shot = shotFromDrag(pull.x, pull.y, this.session.turn, this.pullLimit());
        if (shot && !canEnterArena(this.session.pending.node.position, shot)) {
            this.clearAim(); this.label('guide', '力度不足以入场，已取消；当前卡牌保留，请继续拉弓'); return;
        }
        this.clearAim(!shot);
        if (!shot) { this.label('guide', '已取消 · 按住 Token，向后拖拽发射'); return; }
        this.fire(shot);
    }
    private fire(shot: Shot): void { return this.deploymentFlow.fire(shot); }

    private onContact(self: Collider2D, other: Collider2D, contact: IPhysics2DContact | null): void {
        const mine = self.getComponent(TokenBody), theirs = other.getComponent(TokenBody);
        // A token pair emits twice; count it once using stable match IDs.
        if (!mine || (theirs && mine.id >= theirs.id)) return;
        if (theirs) this.collisions++;
        else this.wallHits++;
        if (this.session.phase !== 'settling' || !this.deploymentFx) return;
        AudioService.play('collision', theirs ? .58 : .38, 110);
        const point = contact?.getWorldManifold().points[0];
        if (!point) return;
        const root = this.world.effects.getComponent(UITransform)!;
        const local = root.convertToNodeSpaceAR(new Vec3(point.x, point.y, 0));
        this.deploymentFx.collision(local);
    }
    private onPreSolve(_self: Collider2D, other: Collider2D, contact: IPhysics2DContact | null): void {
        // Override Box2D's max(materialA, materialB): each GM slider owns its collision type.
        contact?.setRestitution(other.getComponent(TokenBody) ? RULES.restitution : RULES.wallRestitution);
    }
    private deployment(): Deployment[] { return this.session.tokens.filter(t => t.launched && t.enteredArena).map(t => t.snapshot()); }

    private updateTokenIngress(): void {
        // Only switch collision filtering after the entire body enters; its render parent is already final.
        for (const token of this.session.tokens) token.updateIngress();
    }

    update(rawDt: number): void {
        if (!this.loaded) return;
        if (this.paused || this.gmVisible) return;
        this.sampleFrame(rawDt);
        const dt = Math.min(rawDt, 0.1);
        if (this.session.phase === 'result') {
            this.drawEffects(dt);
            return;
        }
        this.deploymentFx?.step(dt);
        this.sling().stepRecoil?.(dt);
        this.camera?.update(dt);
        this.syncRedHeroDeckCamera();
        const deploying = this.deploymentFlow.update(dt);
        if (this.session.phase === 'transition') this.prewarmCombatViews();
        const deploymentHighlights = deploying && this.session.phase !== 'combat' &&
            this.session.phase !== 'finishing';
        if (deploymentHighlights) this.mapView?.updateHighlights(this.session.tokens, dt);
        else this.mapView?.clearHighlights();
        if (!deploying && this.session.phase === 'combat') {
            const finishing = this.combatRunner.advance(this.model!, dt, this.fast, false, (events, elapsed) => {
                this.arrows?.impact(events, elapsed);
                for (const event of events) {
                    if (event.phase === 'attack') AudioService.playHeroAttack(event.hero);
                    else if (event.phase === 'teleport') AudioService.playHeroTeleport(event.hero);
                    else if (event.phase === 'impact') {
                        AudioService.playImpact(event.hero, event.splash);
                        this.effects.push({ ...event, life: .18 });
                    }
                }
            });
            if (finishing) { this.session.phase = 'finishing'; this.session.timer = 0; }
            this.syncCombatViews(this.model!.elapsed, dt);
        } else if (this.session.phase === 'finishing') {
            const finished = this.combatRunner.finish(dt, this.fast, this.troopAssets.deathDuration);
            this.session.timer = this.combatRunner.finishingTime;
            this.syncCombatViews(this.model!.elapsed + this.session.timer, dt);
            if (finished) this.finishCombat();
        }
        this.drawEffects(dt);
        this.hudElapsed += dt;
        if (this.hudElapsed >= 0.1) {
            this.hudElapsed = 0;
            if (this.model) this.refreshCombatHud();
            else this.refreshScore();
        }
    }

    private syncCombatViews(elapsed: number, dt: number): void {
        const speed = this.fast ? 2 : 1, model = this.model!;
        for (const unit of model.units) this.views.get(unit.id)!.sync(unit, speed, elapsed);
        this.arrows?.sync(model.projectiles, model.elapsed, speed);
        this.depthSortElapsed += dt;
        if (this.depthSortElapsed < MatchController.DEPTH_SORT_INTERVAL) return;
        this.depthSortElapsed = 0;
        UnitView.sortByDepth(this.views.values(), !sys.isNative, this.depthScratch);
    }

    private movingSpeedEnvelope(): number { return this.deploymentFlow.movingSpeedEnvelope(); }

    private finishShot(): void { return this.deploymentFlow.finishShot(); }

    private beginCombat(): void {
        this.clearAim(); this.mapView?.clearHighlights(); this.camera?.frame('combat');
        AudioService.stopMusic();
        AudioService.play('battleStart', .68, 0);
        AudioService.play('tokenSpawnUnits', .65, 0);
        // A timed-out pending token must never survive as a destroyed entry in the
        // deployment list. Prune defensively before snapshots and component access.
        const tokens = this.session.tokens.filter(token => isValid(token, true) && isValid(token.node, true));
        this.session.tokens = tokens;
        const data = this.deployment(); this.model = new CombatModel(data, this.session.zones, {
            config: createBattleConfig(this.session.zones),
            obstacles: this.session.obstacles,
        });
        this.combatRunner.reset(this.model.configuration.rules);
        for (const token of tokens) token.beginCombat();
        for (const unit of this.model.units) {
            const view = this.takeUnitView(unit.hero);
            view.node.active = true;
            view.configure(unit, this.troopAssets, true, true, true);
            this.views.set(unit.id, view);
        }
        this.depthSortElapsed = 0;
        UnitView.sortByDepth(this.views.values(), !sys.isNative, this.depthScratch);
        this.session.phase = 'combat'; this.combatRunner.accumulator = 0;
        this.syncVisualSpeed();
        this.label('status', '自动战斗 · 落点决定站位，增益提升兵数与属性');
        this.label('guide', '近战接敌 / 弓兵抛射');
        this.refreshHud();
    }

    private takeUnitView(hero: HeroId): UnitView {
        const pool = this.unitViewPools.get(hero);
        while (pool?.length) {
            const view = pool.pop()!;
            if (isValid(view.node, true)) return view;
        }
        return this.createUnitView();
    }

    private createUnitView(): UnitView {
        const node = instantiate(this.unitPrefab);
        this.setWorldLayer(node);
        this.unitRoot.addChild(node);
        return node.getComponent(UnitView)!;
    }

    private prewarmCombatViews(): void {
        const deadline = Date.now() + UNIT_PREWARM_BUDGET_MS;
        for (const [hero, required] of this.combatTroopDemand()) {
            let have = this.pooledUnitCount(hero);
            while (have < required) {
                this.prewarmUnitView(hero);
                have++;
                if (Date.now() >= deadline) return;
            }
        }
    }

    private combatTroopDemand(): Map<HeroId, number> {
        const demand = new Map<HeroId, number>();
        const config = createBattleConfig(this.session.zones);
        for (const token of this.session.tokens) {
            if (!token.launched || !token.enteredArena || !isValid(token, true) || !isValid(token.node, true)) continue;
            const snapshot = token.snapshot();
            const count = deploymentTroopCount(snapshot, config.zones, config.rules.tokenRadius, config.rules.zoneContactDepth);
            demand.set(snapshot.hero, (demand.get(snapshot.hero) ?? 0) + count);
        }
        return demand;
    }

    private pooledUnitCount(hero: HeroId): number {
        const pool = this.unitViewPools.get(hero);
        if (!pool) return 0;
        for (let index = pool.length - 1; index >= 0; index--) {
            if (!isValid(pool[index].node, true)) pool.splice(index, 1);
        }
        return pool.length;
    }

    private prewarmUnitView(hero: HeroId): void {
        const view = this.createUnitView();
        const action = hero === 'jiantalou' || hero === 'dilei' || hero === 'cike' ? 'idle' : 'walk';
        view.configure({
            id: 0, team: 0, hero, level: 1, hp: 1, maxHp: 1, cooldown: 0,
            x: UNIT_PREWARM_X, y: UNIT_PREWARM_Y, action, facingX: 1,
        }, this.troopAssets, true, true, true);
        view.node.active = false;
        let pool = this.unitViewPools.get(hero);
        if (!pool) { pool = []; this.unitViewPools.set(hero, pool); }
        pool.push(view);
    }

    private refreshCombatHud(): void {
        if (!this.model) return;
        const summary = this.model.summary();
        this.hud.status(`自动战斗  ${summary.count[0]} : ${summary.count[1]}  ·  ${Math.max(0, Math.ceil(this.model.configuration.rules.combatSeconds - this.model.elapsed))}s`);
    }
    private finishCombat(): void {
        this.resolveRound(this.model!.winner!);
    }

    private forceRoundWinner(winner: Team): void {
        if (!this.loaded || this.leaving || this.session.phase === 'result') return;
        this.resolveRound(winner);
    }

    private resolveRound(roundWinner: Team | 'draw'): void {
        if (this.session.phase === 'result' || this.leaving) return;
        AudioService.stopMusic();
        this.session.phase = 'result'; this.hand!.node.active = false;
        this.throwInput?.cancel(); PhysicsSystem2D.instance.enable = false;
        const resolution = this.series.record(roundWinner);
        const resolvedWinner = resolution.winner;
        const summary = this.model?.summary() ?? { count: [0, 0], hp: [0, 0] };
        this.hud.turn(this.session.turn, false);
        this.hud.setSeriesLives(livesBeforeRound(this.series.lives, resolvedWinner, this.series.maxLives));
        this.hud.hideRoundTurn(true);
        // Lock movable battle elements, but leave actor animation tracks untouched.
        for (const token of this.session.tokens) token.setPlaybackScale(0);
        this.arrows?.setSpeed(0);
        this.deploymentFx?.setSpeed(0);
        this.label('status', '本局结束 · 即将进入局数结算');
        const presentation = ++this.roundPresentationSerial;
        this.scheduleOnce(() => {
            if (presentation !== this.roundPresentationSerial || !isValid(this, true) ||
                this.leaving || this.session.phase !== 'result') return;
            this.playRoundSettlement(resolvedWinner, resolution, summary);
        }, ROUND_SETTLEMENT_DELAY);
        if (DEBUG) {
            console.info('[Battle] round', JSON.stringify({
                resolution, currentRound: this.series.currentRound,
                settlementDelay: ROUND_SETTLEMENT_DELAY
            }));
        }
    }

    private playRoundSettlement(roundWinner: Team,
        resolution: ReturnType<BattleSeries['record']>,
        summary: { count: number[]; hp: number[] }): void {
        const match = this.match;
        if (!match) throw new Error('RoundSettlement requires an active match');
        if (DEBUG) console.info('[Battle] round-settlement-open', JSON.stringify({
            round: resolution.round, winner: roundWinner, delay: ROUND_SETTLEMENT_DELAY,
        }));
        AudioService.play(roundWinner === 0 ? 'roundWon' : 'roundLost', .58, 0);
        void this.runRoundPresentation(roundWinner, resolution, summary);
    }

    private async runRoundPresentation(roundWinner: Team,
        resolution: ReturnType<BattleSeries['record']>,
        summary: { count: number[]; hp: number[] }): Promise<void> {
        let view: RoundSettlementView | undefined;
        try {
            view = this.roundSettlement;
            if (!view) throw new Error('RoundSettlement is unavailable');
            await view.play(roundWinner, this.match!, this.avatars, this.series.lives, this.series.maxLives);
        } catch (error) {
            console.warn('[Battle] optional RoundSettlement skipped', error);
        }
        if (!isValid(this, true) || this.leaving) return;
        view?.hide();
        try {
            await this.completeRoundPresentation(resolution, summary);
        } catch (error) {
            this.failRoundTransition(error);
        }
    }

    private failRoundTransition(error: unknown): void {
        console.error('[Battle] round transition failed', error);
        if (!isValid(this, true) || this.leaving) return;
        this.paused = true;
        this.throwInput?.cancel();
        PhysicsSystem2D.instance.enable = false;
        this.syncVisualSpeed(true);
        this.hud.status('对局数据异常，正在返回大厅');
        this.scheduleOnce(() => {
            if (isValid(this, true) && !this.leaving) void this.returnHome();
        }, 1.2);
    }

    private async completeRoundPresentation(resolution: ReturnType<BattleSeries['record']>,
        summary: { count: number[]; hp: number[] }): Promise<void> {
        if (!isValid(this, true) || this.leaving || this.session.phase !== 'result') return;
        if (this.seriesFinalized) return;
        if (!resolution.seriesComplete) {
            this.beginNextRound();
            return;
        }
        this.seriesFinalized = true;
        const winner = resolution.seriesWinner!;
        const app = GameApp.instance;
        const battleTicket = app.battleStart?.ticket;
        const reward = await app.finishMatch(winner);
        if (!isValid(this, true) || this.leaving) return;
        AudioService.stopMusic();
        AudioService.play(winner === 0 ? 'playerWon' : 'playerLost', .62, 0);
        if (reward.ok && winner === 0) AudioService.play('coinMultiple', .4, 0);
        if (app.isTutorialBattle) {
            void app.completeTutorial();
            this.finishTutorialGuide();
        }
        const formatDetail = (value: FinishMatchResult): string => {
            const rewardSummary = value.ok
                ? value.mode === 'peak'
                    ? [`金币 +${value.coins}`, ...(value.items ?? []).map(item => `${item.name} x${item.amount}`)].join(' · ')
                    : `金币 +${value.coins} · 星数 ${value.starsDelta >= 0 ? '+' : ''}${value.starsDelta} · 军功 +${value.merit}`
                : value.message;
            return `系列赛 ${resolution.score[0]} : ${resolution.score[1]}\n剩余兵量 ${summary.count[0]} : ${summary.count[1]}\n${rewardSummary}`;
        };
        const detail = formatDetail(reward);
        let settlementReady = false;
        try {
            const resources = this.resources;
            if (!resources) throw new Error('Battle resource scope is unavailable');
            const settlement = this.settlement;
            if (!isValid(this, true) || this.leaving) return;
            if (settlement) {
                const reportGain = (gain: 'normal' | 'double'): void => {
                    GravityManager.instance.reportBattleGain(winner === 0, gain);
                };
                const doubleActions = battleTicket && canUseRewardedAd(app.platform.kind) ? {
                    showAd: () => app.showRewardedAd(),
                    claim: async () => {
                        const doubled = await app.doubleBattleReward(battleTicket);
                        if (doubled.ok) reportGain('double');
                        return { reward: doubled, detail: formatDetail(doubled) };
                    },
                } : undefined;
                settlement.show(winner, detail, app.profile, resources,
                    () => {
                        reportGain('normal');
                        void this.returnHome();
                    }, reward, doubleActions);
                settlementReady = true;
            }
        } catch (error) {
            console.warn('[Battle] optional BattleSettlement unavailable', error);
        }
        void SceneFlow.instance.prepareHome().catch(error => {
            console.warn('[Battle] home preload deferred:', error);
        });
        if (!settlementReady) {
            this.hud.status(`${detail}\n结算界面加载失败，即将返回大厅`);
            this.scheduleOnce(() => {
                if (isValid(this, true) && !this.leaving) void this.returnHome();
            }, 2.5);
        }
        if (DEBUG) {
            console.info('[Battle] result', JSON.stringify(this.getSnapshot()));
            console.info('[Battle] metrics', JSON.stringify(this.getMetrics()));
        }
    }

    private sampleFrame(rawDt: number): void {
        const frameMs = rawDt * 1000;
        if (!(frameMs > 0) || frameMs > 1000) return;
        this.lastFrameMs = frameMs;
        this.frameSamples++;
        this.averageFrameMs = this.averageFrameMs > 0 ? this.averageFrameMs * .95 + frameMs * .05 : frameMs;
        this.maxFrameMs = Math.max(this.maxFrameMs, frameMs);
    }

    getMetrics(): object {
        const now = this.clock();
        return {
            ready: this.loaded,
            loadMs: this.interactiveAt === undefined ? now - this.metricsStartedAt : this.interactiveAt - this.metricsStartedAt,
            frame: { lastMs: this.lastFrameMs, averageMs: this.averageFrameMs, maxMs: this.maxFrameMs, samples: this.frameSamples },
            simulation: { averageMs: this.combatRunner.simulationMs, droppedSeconds: this.combatRunner.droppedSeconds },
            units: this.model?.units.length ?? 0,
            views: this.views.size,
            projectiles: this.model?.projectiles.length ?? 0,
            effects: this.effects.length,
            map: {
                id: this.session.mapId,
                zones: this.session.zones.map(zone => ({ id: zone.id, bonus: zone.bonus })),
                obstacles: this.session.obstacles.length,
                obstacleColliders: this.world.mountedMap?.getComponentsInChildren(Collider2D).length ?? 0,
            },
            resources: GameApp.instance.res?.metrics() ?? null,
        };
    }

    private drawEffects(dt: number): void {
        if (this.effects.length === 0 && !this.hadEffects) return;
        const g = this.world.effectsGraphics; g.clear();
        for (const effect of this.effects) {
            effect.life -= dt;
            if (effect.life <= 0) continue;
            const color = this.effectColor.fromHEX(TEAM_COLORS[effect.team]);
            color.a = Math.round(effect.life / 0.18 * 220);
            g.strokeColor = color; g.lineWidth = effect.splash > 0 ? 3 : 2;
            g.circle(effect.to.x, effect.to.y + 20, 5 + (1 - effect.life / .18) * 9); g.stroke();
            if (effect.splash > 0) { g.circle(effect.to.x, effect.to.y, effect.splash * (1 - effect.life / 0.24)); g.stroke(); }
        }
        this.effects = this.effects.filter(e => e.life > 0);
        this.hadEffects = this.effects.length > 0;
    }

    private refreshScore(): void { }

    private refreshHud(): void {
        const deploying = ['selecting', 'framing', 'ready', 'settling', 'ai'].includes(this.session.phase);
        const drafting = this.session.phase === 'card-selection';
        const tutorial = GameApp.instance.isTutorialBattle;
        this.hud.turn(this.session.turn, deploying && !drafting);
        if (!tutorial && drafting) {
            this.hud.hideCountdown();
            this.hand?.setCountdown(this.session.turnRemaining);
        } else if (!tutorial && this.session.turn === 0 &&
            (this.session.phase === 'selecting' || this.session.phase === 'framing' || this.session.phase === 'ready')) {
            this.hand?.hideCountdown();
            this.hud.countdown(this.session.turn, this.session.turnRemaining, TURN_DURATION_SECONDS);
        } else {
            this.hand?.hideCountdown();
            this.hud.hideCountdown();
        }
        this.refreshRedHeroDeck();
        if (drafting) {
            this.hand?.refreshDraft(this.session.draftCandidates, this.session.draftPickedCandidates,
                this.session.draftCards,
                this.session.draftCardUnlocks, this.levels, this.session.budget.remaining[0],
                this.session.budget.maximum[0], this.session.budget.remaining[0],
                this.session.cardSelectionAdPending, this.session.cardSelectionPointsClaimed,
                this.session.cardSelectionFreeRerollsRemaining, this.session.cardSelectionPointBonus);
        } else {
            this.hand?.hide();
        }
        const showSelectedCards = !drafting && this.session.turn === 0 &&
            this.session.phase === 'ready';
        this.world.selectedHeroCarousel.setSelectedCards(
            this.session.hand,
            this.session.activeCardIndex,
            showSelectedCards,
        );
        this.refreshTutorialGuide();
    }

    private refreshTutorialGuide(): void {
        const guide = this.tutorialGuide;
        if (!guide || !GameApp.instance.isTutorialBattle) return;
        const step = this.tutorialStep;
        if (step === 'none' || step === 'done' || step === 9) return;
        if (step >= 1 && step <= 6) {
            if (this.session.phase !== 'card-selection') {
                this.tutorialShown = 0;
                guide.hideGuide();
                return;
            }
            if (this.tutorialShown === step) return;
            const target = this.tutorialDraftTarget(step);
            if (!target) return;
            this.tutorialShown = step;
            guide.showForcedStep(step - 1, target, 10);
            return;
        }
        if (step === 7) {
            if (this.session.turn !== 0 || this.session.phase !== 'ready') {
                this.tutorialShown = 0;
                guide.hideGuide();
                return;
            }
            if (this.tutorialShown === 7) return;
            const target = this.world.selectedHeroCarousel.node;
            if (!target.activeInHierarchy) return;
            this.tutorialShown = 7;
            guide.showSwipeGuide(6, target);
            return;
        }
        if (step === 8) {
            if (this.session.turn !== 0 || this.session.phase !== 'ready') {
                this.tutorialShown = 0;
                guide.hideGuide();
                return;
            }
            if (this.tutorialSlingHidden) return;
            if (this.tutorialShown === 8) return;
            this.tutorialShown = 8;
            const sling = this.sling().node;
            guide.showSlingGuide(7, sling.getChildByName('shotSpine') ?? sling);
        }
    }

    private tutorialDraftTarget(step: TutorialStep): Node | undefined {
        if (step === 1 || step === 2 || step === 5) return this.hand?.candidateTarget;
        if (step === 3) return this.hand?.unlockTarget;
        if (step === 4) return this.hand?.refreshTarget;
        if (step === 6) return this.hand?.startTarget;
        return undefined;
    }
    private handlePlayerTimeout(): boolean {
        this.session.playerTimeouts++;
        if (this.session.playerTimeouts < MAX_PLAYER_TIMEOUTS) return false;
        const app = GameApp.instance;
        if (app.isTutorialBattle) {
            void app.completeTutorial();
            this.finishTutorialGuide();
        }
        this.seriesFinalized = true;
        this.session.phase = 'result';
        this.hud.hideCountdown();
        if (this.hand) this.hand.node.active = false;
        this.throwInput?.cancel();
        this.paused = true;
        PhysicsSystem2D.instance.enable = false;
        this.syncVisualSpeed(true);
        void this.escapeBattle();
        return true;
    }
    private async escapeBattle(): Promise<void> {
        if (this.leaving) return;
        await this.returnHome('战斗已结束');
    }

    getSnapshot(): object {
        return {
            matchStage: this.matchStage, hand: this.session.hand, enemyHand: this.session.enemyHand, revision: this.revision,
            tutorialStep: this.tutorialStep,
            draftCandidates: this.session.draftCandidates, draftCards: this.session.draftCards,
            draftPickedCandidates: this.session.draftPickedCandidates,
            draftCardUnlocks: this.session.draftCardUnlocks, activeCardIndex: this.session.activeCardIndex,
            cardSelectionAdPending: this.session.cardSelectionAdPending,
            cardSelectionPointsClaimed: this.session.cardSelectionPointsClaimed,
            cardSelectionFreeRerollUsed: this.session.cardSelectionFreeRerollsRemaining <= 0,
            cardSelectionFreeRerollsRemaining: this.session.cardSelectionFreeRerollsRemaining,
            cardSelectionPointBonus: this.session.cardSelectionPointBonus,
            mode: this.session.mode, phase: this.session.phase, turn: this.session.turn, selected: this.session.selected,
            series: { round: this.series.currentRound, startingTeam: this.series.startingTeam, score: this.series.score, lives: this.series.lives, complete: this.series.complete, winner: this.series.winner },
            used: this.session.budget.used.map(h => h.slice()), actionPoints: this.session.budget.remaining.slice(),
            actionPointLimits: this.session.budget.maximum.slice(), lineup: this.session.budget.lineups, pending: this.session.pending?.snapshot() ?? null,
            turnRemaining: this.session.turnRemaining, playerTimeouts: this.session.playerTimeouts, maxPlayerTimeouts: MAX_PLAYER_TIMEOUTS,
            tokens: this.deployment().map(t => ({
                ...t,
                bonus: bonusAt(t, this.session.zones, RULES.tokenRadius, RULES.zoneContactDepth)
            })), collisions: this.collisions,
            wallHits: this.wallHits, arena: { width: RULES.width, height: RULES.height, ...arenaEdges() }, camera: this.camera?.snapshot(), worldScale: this.board.scale, lastShot: this.session.lastShot, outcome: this.session.latestOutcome,
            map: {
                id: this.session.mapId, seed: this.mapView?.seed ?? null, zones: this.session.zones,
                aimPreview: this.mapView?.aimPreviewVisible ?? false,
                aimOutlines: this.mapView?.aimOutlineCount ?? 0,
                highlightedZones: [...(this.mapView?.highlightedZoneIds ?? [])],
                obstacles: this.session.obstacles
            },
            tuning: currentTuning(), gmOpen: this.gmVisible, shotDeadline: this.session.shotDeadline,
            combat: this.model ? { projectiles: this.model.projectiles.length, units: this.model.units, elapsed: this.model.elapsed, winner: this.model.winner, ...this.model.summary() } : null
        };
    }

    private async returnHome(message?: string): Promise<void> {
        if (this.leaving) return;
        this.leaving = true; this.paused = true; this.throwInput?.cancel();
        PhysicsSystem2D.instance.enable = false;
        this.hud.status('返回主界面…');
        try {
            await SceneFlow.instance.prepareHome().catch(error => {
                console.warn('[Battle] home preload failed; using scene loading fallback:', error);
            });
            AudioService.stopMusic();
            await SceneFlow.instance.enter('home', () => { });
            GameApp.instance.abandonBattle();
            AudioService.playMusic(AUDIO_CLIPS.musicMenu);
            if (message) ToastService.show(message);
        }
        catch (error) {
            if (!this.isValid) return;
            this.leaving = false; this.paused = false;
            PhysicsSystem2D.instance.enable = !this.gmVisible;
            this.hud.status(`返回失败，可重试：${String(error)}`); this.syncVisualSpeed();
        }
    }

    private syncVisualSpeed(forcePause = false): void {
        const speed = forcePause || this.paused || this.gmVisible || this.session.phase === 'result' || this.session.phase === 'building' ? 0 : (this.session.phase === 'combat' || this.session.phase === 'finishing') && this.fast ? 2 : 1;
        for (const view of this.views.values()) view.setPlaybackScale(speed);
        for (const token of this.session.tokens) token.setPlaybackScale(speed);
        this.arrows?.setSpeed(speed);
        this.deploymentFx?.setSpeed(speed);
    }

    private onHide(): void {
        this.paused = true; this.throwInput?.cancel(); PhysicsSystem2D.instance.enable = false; this.syncVisualSpeed();
    }
    private onShow(): void { if (this.leaving) return; this.paused = false; this.combatRunner.accumulator = 0; PhysicsSystem2D.instance.enable = !this.gmVisible; this.syncVisualSpeed(); }
    onDestroy(): void {
        MatchOverlayHandoff.release();
        this.deploymentFlow.cancelPlanning();
        this.unschedule(this.beginNextRound);
        this.cancelTutorialExplanation();
        PhysicsSystem2D.instance.enable = false;
        if (this.previousMaxSubSteps !== undefined) PhysicsSystem2D.instance.maxSubSteps = this.previousMaxSubSteps;
        this.throwInput?.destroy();
        for (const view of [this.hand, this.battlePause]) if (view && isValid(view, true)) view.dispose();
        this.arrows?.clear();
        this.deploymentFx?.destroy();
        this.troopAssets.destroy();
        const tutorialGuide = this.tutorialGuide;
        this.tutorialGuide = undefined;
        if (tutorialGuide && isValid(tutorialGuide, true)) tutorialGuide.dispose();
        this.resources?.dispose();
        if (this.hudCamera?.isValid) { this.hudCamera.clearFlags = this.hudClearFlags; this.hudCamera.visibility = this.hudVisibility; }
        [1, 2, 4].forEach((group, i) => {
            if (this.previousCollisionMasks.length) PhysicsSystem2D.instance.collisionMatrix[group] = this.previousCollisionMasks[i];
        });
        game.off(Game.EVENT_HIDE, this.onHide, this); game.off(Game.EVENT_SHOW, this.onShow, this);
        for (const token of this.session.tokens) if (token.isValid) {
            token.getComponent(Collider2D)?.off(Contact2DType.BEGIN_CONTACT, this.onContact, this);
            token.getComponent(Collider2D)?.off(Contact2DType.PRE_SOLVE, this.onPreSolve, this);
        }
        delete (globalThis as any).__runePrototype;
    }
}
