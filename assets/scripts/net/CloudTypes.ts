export interface CloudHeroProgress { level: number; shards: number; unlocked: boolean }
export interface CloudPlayerState {
    playerId: string;
    nickname: string;
    avatarId: number;
    coins: number;
    netStars: number;
    matches: number;
    merit: number;
    seasonId: string;
    lineup: (string | null)[];
    tutorialCompleted: boolean;
}
export interface CloudTutorialState { tutorialCompleted: boolean }
export interface CloudBootstrap {
    player: CloudPlayerState;
    heroes: Record<string, CloudHeroProgress>;
    season: { seasonId: string; merit: number; claimedMilestoneIds: string[] };
    configVersion: string;
    /** Server-verified Douyin openid exposed for client analytics only when provider is tt. */
    analyticsClientId?: string;
}
export interface CloudDifficulty {
    difficultyId: number;
    name: string;
    enemyHeroLevel: number;
    heroPool: readonly number[];
    aimErrorDeg: number;
    powerErrorRatio: number;
    zoneBase: number;
    zoneBonusPoints: number;
    contestZoneBonus: number;
    displaceEnemyWeight: number;
    actionPoint: number;
}
export interface CloudBattleStart {
    battleId: string;
    ticket: string;
    configVersion: string;
    rankId: number;
    netStars: number;
    difficulty: CloudDifficulty;
    map: { mapId: string; zoneSeed: number };
}
export interface CloudBattleResult {
    duplicate: boolean;
    reward: {
        result: 'win' | 'loss';
        coins: number;
        starsDelta: number;
        merit: number;
        starsBefore: number;
        starsAfter: number;
    };
    player: { coins: number; netStars: number; matches: number; merit: number };
}
export interface CloudRankEntry {
    playerId: string;
    nickname: string;
    avatarId: number;
    netStars: number;
    rank: number;
    isSelf: boolean;
    isBot: boolean;
}
export interface CloudLeaderboard {
    entries: CloudRankEntry[];
    self: CloudRankEntry | null;
    ownRank: number | null;
    seasonId: string;
    cached: boolean;
}
export interface CloudHeroMutation {
    coins: number;
    hero: CloudHeroProgress;
    alreadyUnlocked?: boolean;
    alreadyMax?: boolean;
}
export interface CloudMeritClaim {
    rewardId: number;
    claimed: boolean;
    coins: number;
    granted: { itemId: number; name: string; amount: number; heroKey?: string }[];
    claimedMilestoneIds: string[];
}
export type CloudSidebarButtonState = 'enter' | 'get' | 'no';
export interface CloudSidebarState {
    date: string;
    state: CloudSidebarButtonState;
    entered: boolean;
    claimed: boolean;
    rewardCoins: number;
}
export interface CloudSidebarClaim extends CloudSidebarState {
    duplicate: boolean;
    coins: number;
}

export type CloudWheelDrawMode = 'paid' | 'free';
export interface CloudWheelState {
    date: string;
    groupId: number;
    groupName: string;
    leftTimes: number;
    freeAvailable: boolean;
    nextResetAt: string;
}
export interface CloudWheelReward {
    wheelItemId: number;
    slot: number;
    itemId: number;
    itemName: string;
    itemNum: number;
    tier: number;
    tierName: string;
}
export interface CloudWheelHero {
    key: string;
    level: number;
    shards: number;
    unlocked: boolean;
}
export interface CloudWheelDraw extends CloudWheelState {
    requestId: string;
    duplicate: boolean;
    mode: CloudWheelDrawMode;
    cost: number;
    coins: number;
    reward: CloudWheelReward;
    hero: CloudWheelHero | null;
}
