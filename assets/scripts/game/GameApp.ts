import type { BattleMatch } from '../model/battle/BattleMatch';
import { GameTables, GAME_TABLE_NAMES, TableDocuments } from '../model/config/GameTables';
import {
    HeroProfile,
    HeroProgressStore,
    MAX_LINEUP_SLOTS,
    STARTER_LINEUP,
} from '../model/hero/HeroProgress';
import { JsonAsset, resources, sys } from 'cc';
import { AppConfig, parseConfig, resolveApiBaseUrl } from '../core/Config';
import { EventBus } from '../core/EventBus';
import { Res } from '../core/Res';
import { PlayerSave, Save } from '../core/Save';
import { Api, ApiError } from '../net/Api';
import { CloudClient } from '../net/CloudClient';
import type {
    CloudBattleResult, CloudBattleRewardItem, CloudBattleStart, CloudBootstrap, CloudHeroMutation, CloudLeaderboard, CloudMeritClaim,
    CloudPeakState,
    CloudSidebarClaim, CloudSidebarState, CloudTutorialState, CloudWheelDraw, CloudWheelDrawMode, CloudWheelState,
} from '../net/CloudTypes';
import { createPlatform } from '../sdk/PlatformFactory';
import { isRewardedAdPlatform, isSidebarPlatform } from '../sdk/Platform';
import { GravityManager } from '../sdk/GravityManager';
import { MemoryGuard } from '../sdk/MemoryGuard';
import { bindCoinWallet } from '../ui/main/PlayerGoldView';
import { StartupTrace } from '../core/StartupTrace';
import { assertCompatibleVersion, CLIENT_VERSION } from '../model/config/BuildInfo';
import { SeasonStore } from '../model/season/SeasonStore';
import { PlayerProfile, validatePlayerProfile } from '../model/player/PlayerProfile';
import { parsePlayerNickname } from '../model/player/PlayerNickname';
import { HERO_IDS, HeroId, isDeployableHero } from '../model/config/PrototypeConfig';
import type { BattleKind } from '../model/battle/types';
import { TutorialStateStore } from '../core/TutorialState';
import { DEBUG } from 'cc/env';
import { AudioService } from '../audio/AudioService';
import { BUNDLES } from '../core/Bundles';

export interface AppEvents {
    'match:finished': { winner: 0 | 1 };
    'settings:changed': PlayerSave;
    'profile:changed': Readonly<PlayerProfile>;
    'peak:changed': Readonly<CloudPeakState>;
}
export interface FinishMatchResult {
    ok: boolean;
    message: string;
    coins: number;
    starsDelta: number;
    merit: number;
    mode?: BattleKind;
    items?: readonly CloudBattleRewardItem[];
}

const LEGACY_KEYS = [
    'runestone.player.v1',
    'runestone.heroes.v1',
    'runestone.heroes.unlock-all.v1',
    'runestone.guest.v1.web',
    'runestone.guest.v1.wx',
    'runestone.guest.v1.tt',
    'runestone.tutorial.v1',
];
const WHEEL_REWARD_REVEAL_MS = 5_000;

/** Application-level cloud cache and transport coordinator. Gameplay remains client-owned. */
export class GameApp {
    static readonly instance = new GameApp();
    readonly platform = createPlatform();
    readonly events = new EventBus<AppEvents>();
    readonly save = new Save(sys.localStorage);
    readonly tutorial = new TutorialStateStore(sys.localStorage);
    readonly heroes = new HeroProgressStore();
    readonly seasons = new SeasonStore();
    player: PlayerSave = { schema: 1, music: true, effects: true, matches: 0 };
    profile!: Readonly<PlayerProfile>;
    battleMatch?: BattleMatch;
    battleStart?: CloudBattleStart;
    private battleKind: BattleKind = 'normal';
    config!: AppConfig;
    res!: Res;
    api!: Api;
    cloud!: CloudClient;
    private claimedMilestoneIds: string[] = [];
    private currentSeasonId = '';
    private peakState: Readonly<CloudPeakState> = Object.freeze({
        date: '', steps: 3, progress: 1, available: true, nextResetAt: '',
    });
    private peakGeneration = 0;
    private sessionReady = false;
    private tutorialBattle = false;
    private pending?: Promise<void>;
    private initialized = false;
    private wheelRevealTimer?: ReturnType<typeof setTimeout>;

    initialize(): Promise<void> {
        if (this.initialized) return Promise.resolve();
        if (this.pending) return this.pending;
        this.pending = (async () => {
            MemoryGuard.install();
            this.cleanupLegacyStorage();
            const local = this.save.read();
            this.player = {
                ...this.player,
                music: local.music,
                effects: local.effects,
                sound: local.music && local.effects,
            };
            const asset = await new Promise<JsonAsset>((resolve, reject) => resources.load('config/app', JsonAsset,
                (error, value) => error ? reject(error) : resolve(value)));
            this.config = parseConfig(asset.json);
            this.res = new Res(this.config, this.platform, sys.localStorage);
            await this.res.initialize();
            AudioService.configure(this.res, this.player);
            this.api = new Api(this.platform, resolveApiBaseUrl(this.config));
            this.cloud = new CloudClient(this.api, this.platform);
            const rows = await Promise.all(GAME_TABLE_NAMES.map(async name => {
                const json = await this.res.load(BUNDLES.config, name, JsonAsset);
                return [name, json.json] as const;
            }));
            const documents = {} as TableDocuments;
            for (const [name, value] of rows) documents[name] = value;
            GameTables.install(documents);
            this.heroes.configureRemote({
                unlock: id => this.mutateHero('/heroes/unlock', id),
                upgrade: id => this.mutateHero('/heroes/upgrade', id),
                saveLineup: async lineup => {
                    const state = await this.cloud.request<CloudBootstrap>('/player/lineup', {
                        method: 'PUT', body: { lineup },
                    });
                    this.applyBootstrap(state);
                },
            });
            this.seasons.configure(async () => {
                const ranking = await this.cloud.request<CloudLeaderboard>('/leaderboard');
                return {
                    season: {
                        seasonId: this.currentSeasonId,
                        merit: this.player.merit ?? 0,
                        claimedMilestoneIds: [...this.claimedMilestoneIds],
                        ownRank: ranking.ownRank ?? undefined,
                    },
                    entries: ranking.entries.map(entry => ({
                        playerId: entry.playerId,
                        nickname: entry.nickname,
                        rank: entry.rank,
                        netStars: entry.netStars,
                        avatarId: entry.avatarId,
                        isSelf: entry.isSelf,
                    })),
                };
            }, async id => {
                const result = await this.cloud.request<CloudMeritClaim>('/season/rewards/claim', {
                    method: 'POST',
                    body: { rewardId: id },
                });
                await this.refreshBootstrap();
                return { ok: result.claimed, message: result.claimed ? '军功奖励已领取' : '奖励不可领取' };
            });
            bindCoinWallet({
                coins: () => this.heroes.snapshot().coins,
                subscribe: listener => this.heroes.subscribe(listener),
            });
            this.initialized = true;
            if (DEBUG) {
                (globalThis as any).__runeMemory = { snapshot: () => MemoryGuard.snapshot() };
                (globalThis as any).__runeCloud = {
                    snapshot: () => ({
                        profile: this.profile,
                        player: this.player,
                        heroes: this.heroes.snapshot(),
                        battle: this.battleStart,
                        tutorial: {
                            completed: this.tutorial.completed(),
                            forced: this.tutorial.forceForTesting(),
                            battle: this.tutorialBattle,
                        },
                        configVersion: this.configVersion,
                        remoteVersion: this.res.remoteVersion,
                    }),
                    resetTutorial: () => this.tutorial.reset(),
                    setTutorialTestMode: (enabled: boolean) => {
                        this.tutorial.setForceForTesting(enabled);
                        this.syncDebugState();
                    },
                };
            }
            StartupTrace.mark('tables-ready');
            StartupTrace.mark('config-ready');
        })().catch(error => { this.pending = undefined; throw error; });
        return this.pending;
    }

    async checkVersion(): Promise<void> {
        assertCompatibleVersion(CLIENT_VERSION, this.config);
        StartupTrace.mark('version-ready');
    }

    async prepareSession(): Promise<void> {
        if (this.sessionReady && this.profile) return;
        const state = await this.cloud.bootstrap();
        this.applyBootstrap(state);
        const openid = state.analyticsClientId || this.cloud.analyticsClientId;
        GravityManager.instance.start({
            platform: this.platform.kind,
            openid,
            name: state.player.nickname,
            isNewUser: this.cloud.loginCreated,
            config: this.config,
        });
        this.sessionReady = true;
        StartupTrace.mark('session-ready');
    }

    async refreshBootstrap(): Promise<void> {
        const state = await this.cloud.bootstrap();
        this.applyBootstrap(state);
    }

    get peakDaily(): Readonly<CloudPeakState> { return this.peakState; }

    async refreshPeakState(): Promise<Readonly<CloudPeakState>> {
        const generation = ++this.peakGeneration;
        const state = await this.cloud.request<CloudPeakState>('/player/peak');
        if (generation !== this.peakGeneration) return this.peakState;
        this.applyPeakState(state);
        return this.peakState;
    }

    async loadSidebarState(): Promise<CloudSidebarState> {
        return this.cloud.request<CloudSidebarState>('/sidebar/state');
    }

    async enterDouyinSidebar(): Promise<CloudSidebarState> {
        if (this.platform.kind === 'web') {
            // Browser preview keeps local reward-flow testing deterministic.
            await new Promise(resolve => setTimeout(resolve, 250));
        } else {
            if (!isSidebarPlatform(this.platform)) throw new Error('当前平台不支持抖音侧边栏');
            await this.platform.openSidebar();
        }
        return this.cloud.request<CloudSidebarState>('/sidebar/entered', { method: 'POST' });
    }

    async claimSidebarReward(): Promise<CloudSidebarClaim> {
        const result = await this.cloud.request<CloudSidebarClaim>('/sidebar/reward/claim', { method: 'POST' });
        this.heroes.applyCloud({ ...this.heroes.snapshot(), coins: result.coins });
        return result;
    }

    async loadWheelState(): Promise<CloudWheelState> {
        return this.cloud.request<CloudWheelState>('/wheel/state');
    }

    async showRewardedAd(): Promise<boolean> {
        if (!isRewardedAdPlatform(this.platform)) throw new Error('当前平台不支持激励视频广告');
        const adUnitId = this.config.douyinRewardedAdUnitId ?? '';
        AudioService.pauseMusic();
        try {
            const completed = await this.platform.showRewardedAd(adUnitId);
            // Report every closed creative; completion is already enforced by the caller.
            GravityManager.instance.reportRewardedAd(adUnitId);
            return completed;
        } finally {
            AudioService.resumeMusic();
        }
    }

    async drawWheel(mode: CloudWheelDrawMode, requestId: string, chargedCoins = 0): Promise<CloudWheelDraw> {
        const revealAt = Date.now() + WHEEL_REWARD_REVEAL_MS;
        const before = this.heroes.snapshot();
        if (mode === 'paid' && chargedCoins > 0) {
            const provisional = this.heroes.snapshot();
            provisional.coins = Math.max(0, provisional.coins - chargedCoins);
            this.heroes.applyCloud(provisional);
        }
        let result: CloudWheelDraw;
        let profile: HeroProfile;
        try {
            result = await this.cloud.request<CloudWheelDraw>('/wheel/draw', {
                method: 'POST',
                body: { mode, requestId },
            });
            if (!Number.isSafeInteger(result.groupId) || result.groupId <= 0 ||
                !Number.isSafeInteger(result.leftTimes) || result.leftTimes < 1 || result.leftTimes > 5 ||
                !Number.isSafeInteger(result.reward?.slot) || result.reward.slot < 1 || result.reward.slot > 8)
                throw new Error('抽奖服务返回的数据无效');
            profile = this.heroes.snapshot();
            profile.coins = result.coins;
            if (result.hero) {
                if (!HERO_IDS.includes(result.hero.key as HeroId)) throw new Error('抽奖服务返回了未知英雄');
                profile.heroes[result.hero.key as HeroId] = {
                    level: result.hero.level,
                    shards: result.hero.shards,
                    unlocked: result.hero.unlocked,
                };
            }
            GravityManager.instance.reportWheelSpin(mode);
        } catch (error) {
            this.heroes.applyCloud(before);
            throw error;
        }
        // Keep the provisional wallet value readable for the whole reveal. Commit and
        // publish the authoritative draw result once, five seconds after the draw began.
        if (this.wheelRevealTimer !== undefined) clearTimeout(this.wheelRevealTimer);
        this.wheelRevealTimer = setTimeout(() => {
            this.wheelRevealTimer = undefined;
            this.heroes.applyCloud(profile);
        }, Math.max(0, revealAt - Date.now()));
        return result;
    }

    async updateProfile(patch: { nickname?: string; avatarId?: number }): Promise<boolean> {
        if (patch.nickname !== undefined) {
            const parsed = parsePlayerNickname(patch.nickname);
            if (parsed.error) {
                console.warn('[Cloud] nickname rejected before request:', parsed.error);
                return false;
            }
            patch = { ...patch, nickname: parsed.nickname };
        }
        try {
            const state = await this.cloud.request<CloudBootstrap>('/player/profile', {
                method: 'PATCH', body: patch,
            });
            this.applyBootstrap(state);
            return true;
        } catch (error) {
            console.warn('[Cloud] profile update failed', error);
            return false;
        }
    }

    get currentBattleKind(): BattleKind { return this.tutorialBattle ? 'normal' : this.battleKind; }
    get isPeakBattle(): boolean { return this.currentBattleKind === 'peak'; }

    async startBattle(kind: BattleKind = 'normal'): Promise<CloudBattleStart> {
        if (this.battleStart && this.battleKind === kind) return this.battleStart;
        this.battleStart = undefined;
        this.battleMatch = undefined;
        this.battleKind = kind;
        try {
            this.battleStart = await this.cloud.request<CloudBattleStart>('/battles/start', {
                method: 'POST',
                body: { configVersion: this.configVersion, ...(kind === 'peak' ? { mode: 'peak' } : {}) },
            });
            this.applyPeakState(this.battleStart.peak);
            this.syncDebugState();
            return this.battleStart;
        } catch (error) {
            if (error instanceof ApiError) throw error;
            throw new Error(`匹配服务暂不可用：${String(error)}`);
        }
    }

    get isTutorialBattle(): boolean { return this.tutorialBattle; }

    /** Only the participating lineups' assets are required for the opening battle. */
    get battleHeroIds(): readonly HeroId[] {
        if (this.tutorialBattle) return STARTER_LINEUP;
        const lineup = this.heroes.snapshot().lineup.filter((id): id is HeroId => !!id);
        const difficultyId = this.battleStart?.difficulty?.difficultyId;
        const ai = difficultyId === undefined ? undefined : GameTables.current.ai[difficultyId];
        const enemyPools = ai ? GameTables.current.heroPools(ai, this.currentBattleKind) : [];
        const ids = new Set<HeroId>(lineup);
        for (const pool of enemyPools) for (const hero of pool) ids.add(hero);
        if (!ids.size) STARTER_LINEUP.forEach(id => ids.add(id));
        return Array.from(ids);
    }

    async startTutorialBattle(): Promise<CloudBattleStart> {
        this.tutorialBattle = true;
        this.battleKind = 'normal';
        const battle = await this.startBattle('normal');
        this.battleStart = { ...battle, map: { ...battle.map, mapId: 'map_1_1' } };
        return this.battleStart;
    }

    async completeTutorial(): Promise<boolean> {
        let lastError: unknown;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                const state = await this.cloud.request<CloudTutorialState>('/player/tutorial/complete', { method: 'POST' });
                if (state?.tutorialCompleted !== true) throw new Error('服务端未确认新手引导完成状态');
                this.tutorial.applyServer(true);
                this.syncDebugState();
                return true;
            } catch (error) {
                lastError = error;
                if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
            }
        }
        console.error('[Tutorial] failed to persist completion on server', lastError);
        return false;
    }

    abandonBattle(): void {
        this.tutorialBattle = false;
        this.battleKind = 'normal';
        this.battleStart = undefined;
        this.battleMatch = undefined;
        this.syncDebugState();
    }

    async finishMatch(winner: 0 | 1): Promise<FinishMatchResult> {
        const battle = this.battleStart;
        if (!battle) return { ok: false, message: '缺少服务端对局票据', coins: 0, starsDelta: 0, merit: 0 };
        let lastError: unknown;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                const result = await this.cloud.request<CloudBattleResult>('/battles/finish', {
                    method: 'POST',
                    body: {
                        ticket: battle.ticket, result: winner === 0 ? 'win' : 'loss',
                        ...(this.currentBattleKind === 'peak' ? { mode: 'peak' } : {}),
                    },
                });
                const settled = this.applyBattleResult(result, winner,
                    result.duplicate ? '奖励已确认' : '结算成功');
                this.battleStart = undefined;
                this.battleMatch = undefined;
                this.syncDebugState();
                return settled;
            } catch (error) {
                lastError = error;
                if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
            }
        }
        console.error('[Cloud] battle settlement failed after retries', lastError);
        return { ok: false, message: `结算失败，请重试：${String(lastError)}`, coins: 0, starsDelta: 0, merit: 0 };
    }

    async doubleBattleReward(ticket: string): Promise<FinishMatchResult> {
        try {
            const result = await this.cloud.request<CloudBattleResult>('/battles/double', {
                method: 'POST',
                body: { ticket, ...(this.currentBattleKind === 'peak' ? { mode: 'peak' } : {}) },
            });
            return this.applyBattleResult(result, result.reward.result === 'win' ? 0 : 1,
                result.duplicate ? '双倍奖励已确认' : '双倍奖励领取成功');
        } catch (error) {
            return { ok: false, message: `双倍奖励领取失败：${String(error)}`, coins: 0, starsDelta: 0, merit: 0 };
        }
    }

    private applyBattleResult(result: CloudBattleResult, winner: 0 | 1, message: string): FinishMatchResult {
        this.player = {
            ...this.player,
            matches: result.player.matches,
            netStars: result.player.netStars,
            merit: result.player.merit,
        };
        this.profile = this.buildProfile();
        const profile = this.heroes.snapshot();
        profile.coins = result.player.coins;
        if (result.heroes) {
            for (const id of HERO_IDS) {
                const progress = result.heroes[id];
                if (progress) profile.heroes[id] = { ...progress };
            }
        }
        this.applyPeakState(result.peak);
        this.heroes.applyCloud(profile);
        this.save.write(this.player);
        this.seasons.invalidate();
        this.events.emit('match:finished', { winner });
        this.events.emit('profile:changed', this.profile);
        return {
            ok: true,
            message,
            coins: result.reward.coins,
            starsDelta: result.reward.starsDelta,
            merit: result.reward.merit,
            mode: result.reward.mode ?? this.currentBattleKind,
            items: result.reward.items ?? [],
        };
    }

    setSound(sound: boolean): boolean {
        this.player = { ...this.player, music: sound, effects: sound, sound };
        AudioService.setMusicEnabled(sound);
        AudioService.setEffectsEnabled(sound);
        this.events.emit('settings:changed', this.player);
        this.syncDebugState();
        return this.save.write(this.player);
    }

    setMusicEnabled(music: boolean): boolean {
        this.player = { ...this.player, music, sound: music && this.player.effects };
        AudioService.setMusicEnabled(music);
        this.events.emit('settings:changed', this.player);
        this.syncDebugState();
        return this.save.write(this.player);
    }

    setEffectsEnabled(effects: boolean): boolean {
        this.player = { ...this.player, effects, sound: this.player.music && effects };
        AudioService.setEffectsEnabled(effects);
        this.events.emit('settings:changed', this.player);
        this.syncDebugState();
        return this.save.write(this.player);
    }

    get configVersion(): string { return this.configStateVersion; }
    private configStateVersion = '';

    private async mutateHero(path: string, id: HeroId): Promise<{ coins: number; hero: { level: number; shards: number; unlocked: boolean } }> {
        const result = await this.cloud.request<CloudHeroMutation>(path, { method: 'POST', body: { heroKey: id } });
        return { coins: result.coins, hero: result.hero };
    }

    private applyBootstrap(state: CloudBootstrap): void {
        const { player, heroes, season } = state;
        this.applyPeakState(state.peak);
        validatePlayerProfile({
            playerId: player.playerId,
            nickname: player.nickname,
            avatar: player.avatarId,
            netStars: player.netStars,
        });
        this.tutorial.applyServer(player.tutorialCompleted);
        this.configStateVersion = state.configVersion;
        this.currentSeasonId = season.seasonId;
        this.claimedMilestoneIds = [...season.claimedMilestoneIds];
        this.player = {
            schema: 1,
            music: this.player.music,
            effects: this.player.effects,
            sound: this.player.music && this.player.effects,
            matches: player.matches,
            netStars: player.netStars,
            merit: player.merit,
            identity: {
                playerId: player.playerId,
                nickname: player.nickname,
                avatar: player.avatarId,
            },
        };
        this.profile = this.buildProfile();
        this.heroes.configureLineupStorage(`runestone.hero.lineup-unlocks.${player.playerId}`);
        const cloudProfile: HeroProfile = {
            schema: 1,
            coins: player.coins,
            heroes: {} as HeroProfile['heroes'],
            lineup: this.validateLineup(player.lineup, heroes),
        };
        for (const id of HERO_IDS) {
            const entry = heroes[id];
            cloudProfile.heroes[id] = entry
                ? { level: entry.level, shards: entry.shards, unlocked: entry.unlocked }
                : { level: 1, shards: 0, unlocked: isDeployableHero(id) };
        }
        this.heroes.applyCloud(cloudProfile);
        this.seasons.invalidate();
        this.save.write(this.player);
        this.events.emit('profile:changed', this.profile);
        this.syncDebugState();
    }

    private applyPeakState(state: CloudPeakState | undefined): void {
        if (!state || !Number.isFinite(state.steps)) return;
        this.peakGeneration++;
        const steps = Math.max(0, Math.min(3, Math.floor(state.steps)));
        const progress = Number.isFinite(state.progress)
            ? Math.max(0, Math.min(1, state.progress))
            : steps / 3;
        const next: Readonly<CloudPeakState> = Object.freeze({
            date: typeof state.date === 'string' ? state.date : '',
            steps,
            progress,
            available: state.available === true || steps >= 3,
            nextResetAt: typeof state.nextResetAt === 'string' ? state.nextResetAt : '',
        });
        this.peakState = next;
        this.events.emit('peak:changed', next);
    }

    private validateLineup(lineup: readonly (string | null)[], heroes: CloudBootstrap['heroes']): (HeroId | null)[] {
        const valid = Array.from({ length: MAX_LINEUP_SLOTS }, (_, index) => {
            const id = lineup[index];
            return id && HERO_IDS.includes(id as HeroId) && heroes[id]?.unlocked ? id as HeroId : null;
        });
        if (valid.some(Boolean)) return valid;
        valid.fill(null);
        STARTER_LINEUP.forEach((id, index) => { valid[index] = id; });
        return valid;
    }

    private buildProfile(): Readonly<PlayerProfile> {
        const identity = this.player.identity;
        if (!identity) throw new Error('云端玩家身份缺失');
        const profile = { playerId: identity.playerId, nickname: identity.nickname, avatar: identity.avatar,
            netStars: this.player.netStars ?? 0 };
        validatePlayerProfile(profile);
        return Object.freeze(profile);
    }

    private cleanupLegacyStorage(): void {
        for (const key of LEGACY_KEYS) {
            try { sys.localStorage.removeItem(key); } catch { /* best effort */ }
        }
    }

    private syncDebugState(): void {
        if (!DEBUG || typeof document === 'undefined') return;
        const heroes = this.heroes.snapshot().heroes;
        document.documentElement.dataset.runeState = JSON.stringify({
            player: this.player,
            huopaoche: heroes.huopaoche,
            unlockedHeroes: HERO_IDS.filter(id => heroes[id].unlocked),
            configVersion: this.configStateVersion,
            claimedMilestoneIds: this.claimedMilestoneIds,
            battle: this.battleStart ? {
                battleId: this.battleStart.battleId,
                difficulty: this.battleStart.difficulty,
                map: this.battleStart.map,
            } : null,
        });
    }

}
