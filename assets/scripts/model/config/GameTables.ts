import { rangedAttack } from '../battle/CombatTiming';
import type { BattleKind, HeroId } from '../battle/types';

export const GAME_TABLE_NAMES = ['hero_config', 'hero_level_config', 'item_config', 'ai_difficulty_config', 'rank_config',
    'season_merit_reward', 'season_ranking_reward', 'wheel_reward_config'] as const;
export type GameTableName = typeof GAME_TABLE_NAMES[number];
export type TableDocuments = Record<GameTableName, unknown>;
const NORMAL_HERO_POOL_FIELDS = ['hero_pool_1', 'hero_pool_2', 'hero_pool_3'] as const;
const CHALLENGE_HERO_POOL_FIELDS = [
    'challenge_hero_pool_1', 'challenge_hero_pool_2', 'challenge_hero_pool_3',
    'challenge_hero_pool_4', 'challenge_hero_pool_5',
] as const;
type HeroPoolField = typeof NORMAL_HERO_POOL_FIELDS[number] | typeof CHALLENGE_HERO_POOL_FIELDS[number];
export interface HeroRow {
    name: string; hp: number; hp_bonus: number; attack: number; attack_bonus: number;
    move_speed_px_s: number; move_speed_px_s_bonus: number; attack_rate_s: number; attack_rate_s_bonus: number;
    attack_wait_s: number; attack_wait_s_bonus: number; attack_range_px: number; attack_range_px_bonus: number;
    initial_count: number; initial_count_bonus: number; action_point_cost: number;
    fragment_item_id: number; initially_unlocked: number; unlock_fragments: number; tier: number;
    tier_name: string; hero_description: string; attack_tier: 1 | 2; hero_scale: number;
}
export interface LevelRow { hp_multiplier: number; attack_multiplier: number; next_level_gold: number; next_level_fragments: number; can_upgrade: number }
export interface ItemRow { name: string; tier: number; tier_name: string; item_type: string }
export interface AIRow {
    total_star_count: number; enemy_hero_level: number;
    hero_pool_1: string; hero_pool_2: string; hero_pool_3: string;
    challenge_hero_pool_1: string; challenge_hero_pool_2: string; challenge_hero_pool_3: string;
    challenge_hero_pool_4: string; challenge_hero_pool_5: string;
    aim_error_deg: number;
    power_error_ratio: number; zone_base: number; zone_bonus_points: number;
    contest_zone_bonus: number; displace_enemy_weight: number; action_point: number; challenge_action_point: number;
}
export type AIRuntime = Omit<AIRow, 'total_star_count' | 'challenge_action_point'>;
export interface RankRow { name: string; division_start: number; min_stars: number; max_stars: number; stars_per_division: number; is_repeating: number; repeat_start: number; name_template: string; ai_difficulty_id: number }
export interface MeritReward { id: number; requiredMerit: number; items: readonly { id: number; amount: number }[] }
export interface RankingReward { id: number; name: string; minRank: number; maxRank: number; items: readonly { id: number; amount: number }[] }
export interface WheelRewardRow {
    wheelGroupId: number;
    wheelGroupName: string;
    prizeTier: number;
    tierName: string;
    itemId: number;
    itemName: string;
    itemNum: number;
    weight: number;
    pityGuarantee: 0 | 1;
    slot: number;
    isBuff: 0 | 1;
}
export interface WheelRewardGroup {
    id: number;
    name: string;
    slots: readonly WheelRewardRow[];
    totalWeight: number;
}
/** IDs are the stable bridge between existing saved string IDs and designer-owned numeric IDs. */
export const HERO_TABLE_IDS: Record<HeroId, number> = { swordsman: 1, archer: 2, cavalry: 3, shield: 4, huopaoche: 5, gongnuche: 6,
    guanyu: 7, zhangfei: 8, simayi: 9, zhugeliang: 10, liubei: 11, caocao: 12, huangzhong: 13, sunquan: 14,
    zhaoyun: 15, lvbu: 16, zhouyu: 17, xiaoqiao: 18, dianwei: 19,
    jiantalou: 20, huotongbing: 21, dilei: 22, xiangbing: 23, cike: 24 };
const HERO_TIER_NAMES: Readonly<Record<number, string>> = {
    1: '普通', 2: '稀有', 3: '精英', 4: '史诗',
};
const HERO_BY_TABLE_ID = Object.entries(HERO_TABLE_IDS).reduce<Record<string, HeroId>>((byId, [hero, id]) => {
    byId[String(id)] = hero as HeroId;
    return byId;
}, {});
export function parseHeroPool(value: string, label = 'hero_pool'): readonly HeroId[] {
    if (typeof value !== 'string' || !/^[1-9]\d*(?:\|[1-9]\d*)*$/.test(value))
        throw new Error(`${label}: expected pipe-separated numeric hero IDs`);
    const ids = value.split('|').map(Number);
    // A difficulty may offer nine candidate heroes even though the player lineup has eight slots.
    if (ids.length > 9) throw new Error(`${label}: supports at most 9 heroes`);
    // Each pool is the red (AI) play sequence for one round, so heroes may repeat.
    const heroes = ids.map(id => HERO_BY_TABLE_ID[String(id)]);
    if (heroes.some(hero => !hero)) throw new Error(`${label}: unknown hero ID`);
    return Object.freeze(heroes as HeroId[]);
}
type Rows<T> = Readonly<Record<string, Readonly<T>>>;
function cloneDocuments(documents: TableDocuments): TableDocuments {
    return JSON.parse(JSON.stringify(documents)) as TableDocuments;
}
function candidateDocuments(id: number, row: HeroRow): TableDocuments {
    const source = GameTables['sourceDocuments'];
    if (!source) throw new Error('Game tables have not loaded');
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`hero_config/${id}: invalid row id`);
    const documents = cloneDocuments(source);
    const heroes = documents.hero_config;
    if (!heroes || Array.isArray(heroes) || typeof heroes !== 'object')
        throw new Error('hero_config: empty or invalid table');
    const table = heroes as Record<string, unknown>;
    const existing = table[String(id)];
    if (!existing || Array.isArray(existing) || typeof existing !== 'object')
        throw new Error(`hero_config/${id}: invalid record`);
    table[String(id)] = { ...existing, ...row };
    return documents;
}
function table<T>(name: GameTableName, value: unknown, positive: string[], integers: string[], texts: string[], flags: string[] = [],
    nonnegative: string[] = []): Rows<T> {
    if (!value || Array.isArray(value) || typeof value !== 'object' || !Object.keys(value).length) throw new Error(`${name}: empty or invalid table`);
    const result: Record<string, Readonly<T>> = {};
    for (const [id, row] of Object.entries(value)) {
        if (!/^[1-9]\d*$/.test(id) || !row || Array.isArray(row) || typeof row !== 'object') throw new Error(`${name}/${id}: invalid record`);
        for (const field of [...positive, ...nonnegative, ...integers]) {
            const n = (row as any)[field];
            if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || (positive.includes(field) && n <= 0) || (integers.includes(field) && !Number.isSafeInteger(n)))
                throw new Error(`${name}/${id}/${field}: invalid number`);
        }
        for (const field of texts) if (typeof (row as any)[field] !== 'string' || !(row as any)[field]) throw new Error(`${name}/${id}/${field}: missing text`);
        for (const field of flags) if (![0, 1].includes((row as any)[field])) throw new Error(`${name}/${id}/${field}: expected 0 or 1`);
        result[id] = Object.freeze({ ...row }) as Readonly<T>;
    }
    return Object.freeze(result);
}

/** Validates all six documents before publishing. Pure data: no Cocos/resource imports. */
export class GameTables {
    private static value?: GameTables;
    private static sourceDocuments?: TableDocuments;
    static get ready(): boolean { return !!this.value; }
    static get current(): GameTables { if (!this.value) throw new Error('Game tables have not loaded'); return this.value; }
    static install(documents: TableDocuments): GameTables {
        const snapshot = cloneDocuments(documents);
        const next = new GameTables(snapshot);
        this.sourceDocuments = snapshot;
        this.value = next;
        return next;
    }
    /** Validate a hero edit against every affected game-table rule without publishing it. */
    static validateHeroRow(id: number, row: HeroRow): void {
        new GameTables(candidateDocuments(id, row));
    }
    /** Publish a saved hero row so the running battle immediately reads the new values. */
    static setHeroRow(id: number, row: HeroRow): GameTables {
        const documents = candidateDocuments(id, row);
        const next = new GameTables(documents);
        this.sourceDocuments = documents;
        this.value = next;
        return next;
    }
    readonly heroes: Rows<HeroRow>;
    readonly levels: Rows<LevelRow>;
    readonly items: Rows<ItemRow>;
    readonly ai: Rows<AIRow>;
    readonly ranks: Rows<RankRow>;
    readonly milestones: readonly MeritReward[];
    readonly seasonRankingRewards: readonly RankingReward[];
    readonly wheelGroups: Readonly<Record<number, WheelRewardGroup>>;
    readonly maxHeroLevel: number;
    constructor(documents: TableDocuments) {
        this.heroes = table('hero_config', documents.hero_config, ['hp', 'attack', 'attack_range_px', 'hero_scale'],
            ['initial_count', 'initial_count_bonus', 'action_point_cost', 'fragment_item_id', 'unlock_fragments', 'tier', 'attack_tier'],
            ['name', 'tier_name', 'hero_description'], ['initially_unlocked'],
            ['move_speed_px_s', 'attack_rate_s', 'attack_wait_s', 'hp_bonus', 'attack_bonus', 'move_speed_px_s_bonus',
                'attack_rate_s_bonus', 'attack_wait_s_bonus', 'attack_range_px_bonus']);
        this.levels = table('hero_level_config', documents.hero_level_config, ['hp_multiplier', 'attack_multiplier'], ['next_level_gold', 'next_level_fragments'], [], ['can_upgrade']);
        this.items = table('item_config', documents.item_config, [], ['tier'], ['name', 'tier_name', 'item_type']);
        this.ai = table('ai_difficulty_config', documents.ai_difficulty_config,
            ['enemy_hero_level'], ['total_star_count', 'enemy_hero_level', 'action_point', 'challenge_action_point'],
            [...NORMAL_HERO_POOL_FIELDS, ...CHALLENGE_HERO_POOL_FIELDS]);
        // max_stars intentionally permits -1 for the last, unbounded rank.
        this.ranks = table('rank_config', documents.rank_config, ['stars_per_division'], ['min_stars', 'division_start', 'repeat_start', 'ai_difficulty_id'], ['name', 'name_template'], ['is_repeating']);
        this.maxHeroLevel = Object.keys(this.levels).length;
        for (let i = 1; i <= this.maxHeroLevel; i++) if (!this.levels[i]) throw new Error(`hero_level_config: missing level ${i}`);
        for (const [id, key] of Object.entries(HERO_TABLE_IDS)) {
            const h = this.heroes[key];
            if (!h || !h.initial_count || !h.action_point_cost || this.items[h.fragment_item_id]?.item_type !== 'hero_fragment') throw new Error(`hero_config/${id}: missing hero/fragment item`);
        }
        for (const [id, hero] of Object.entries(this.heroes)) {
            if (HERO_TIER_NAMES[hero.tier] !== hero.tier_name)
                throw new Error(`hero_config/${id}/tier: expected 1..4 with matching tier_name`);
            if (hero.attack_tier !== 1 && hero.attack_tier !== 2) throw new Error(`hero_config/${id}/attack_tier: expected 1 or 2`);
            const expectedTier = rangedAttack(HERO_BY_TABLE_ID[id]) ? 2 : 1;
            if (hero.attack_tier !== expectedTier)
                throw new Error(`hero_config/${id}/attack_tier: does not match combat attack definition`);
            // Mines are passive traps: they have no swing cadence and only detonate at zero HP.
            const passiveMine = HERO_BY_TABLE_ID[id] === 'dilei' && hero.attack_rate_s === 0 && hero.attack_wait_s === 0;
            if (hero.attack_tier === 1 && !passiveMine && (hero.attack_rate_s <= 0 || hero.attack_wait_s !== 0))
                throw new Error(`hero_config/${id}: melee requires attack_rate_s > 0 and attack_wait_s = 0`);
            if (hero.attack_tier === 2 && (hero.attack_wait_s <= 0 || hero.attack_rate_s !== 0))
                throw new Error(`hero_config/${id}: ranged requires attack_wait_s > 0 and attack_rate_s = 0`);
        }
        const usedFragments = Object.values(this.heroes).map(row => row.fragment_item_id);
        if (new Set(usedFragments).size !== usedFragments.length) throw new Error('hero_config: duplicate fragment item');
        for (const [id, row] of Object.entries(this.ai)) {
            if (!this.levels[row.enemy_hero_level]) throw new Error(`ai_difficulty_config/${id}: unknown enemy level`);
            for (const field of ['aim_error_deg', 'power_error_ratio', 'zone_base', 'zone_bonus_points',
                'contest_zone_bonus', 'displace_enemy_weight'] as const)
                if (!Number.isFinite(row[field]) || row[field] < 0 || (field === 'power_error_ratio' && row[field] > 1))
                    throw new Error(`ai_difficulty_config/${id}/${field}: invalid number`);
            for (const field of [...NORMAL_HERO_POOL_FIELDS, ...CHALLENGE_HERO_POOL_FIELDS])
                parseHeroPool(row[field], `ai_difficulty_config/${id}/${field}`);
        }
        let previousTotalStars = -1;
        for (const [id, row] of this.aiEntries()) {
            if (row.total_star_count < 0 || row.total_star_count <= previousTotalStars)
                throw new Error(`ai_difficulty_config/${id}/total_star_count: thresholds must be non-negative and strictly increasing`);
            previousTotalStars = row.total_star_count;
        }
        let previousMax = -1;
        for (const [id, row] of this.rankEntries()) {
            if (!this.ai[row.ai_difficulty_id] || !Number.isSafeInteger(row.max_stars) || row.max_stars < -1 || row.min_stars !== previousMax + 1 || (row.max_stars !== -1 && row.max_stars < row.min_stars)) throw new Error(`rank_config/${id}: invalid rank interval/AI`);
            previousMax = row.max_stars;
        }
        if (previousMax !== -1) throw new Error('rank_config: last rank must be unbounded');
        const rewards = table<Record<string, number>>('season_merit_reward', documents.season_merit_reward, [],
            ['required_merit', ...Array.from({ length: 6 }, (_, i) => [`item_${i + 1}`, `amount_item_${i + 1}`]).reduce((a, b) => a.concat(b), [])], []);
        this.milestones = Object.freeze(Object.entries(rewards).map(([id, row]) => {
            const items: { id: number; amount: number }[] = [];
            for (let i = 1; i <= 6; i++) {
                const item = row[`item_${i}`], amount = row[`amount_item_${i}`];
                if (item <= 0) {
                    if (amount !== 0) throw new Error(`season_merit_reward/${id}: amount requires a positive item id`);
                    continue;
                }
                if (!this.items[item]) throw new Error(`season_merit_reward/${id}: unknown item ${item}`);
                if (amount <= 0) throw new Error(`season_merit_reward/${id}: item ${item} requires a positive amount`);
                items.push(Object.freeze({ id: item, amount }));
            }
            return Object.freeze({ id: Number(id), requiredMerit: row.required_merit, items: Object.freeze(items) });
        }).sort((a, b) => a.requiredMerit - b.requiredMerit || a.id - b.id));
        const rankingRows = documents.season_ranking_reward;
        if (!rankingRows || Array.isArray(rankingRows) || typeof rankingRows !== 'object' || !Object.keys(rankingRows).length)
            throw new Error('season_ranking_reward: empty or invalid table');
        let previousRank = 0;
        this.seasonRankingRewards = Object.freeze(Object.entries(rankingRows).map(([key, value]) => {
            if (!/^[1-9]\d*$/.test(key) || !value || Array.isArray(value) || typeof value !== 'object')
                throw new Error(`season_ranking_reward/${key}: invalid record`);
            const row = value as Record<string, unknown>;
            const minRank = row.min_rank, maxRank = row.max_rank;
            if (typeof row.name !== 'string' || !row.name) throw new Error(`season_ranking_reward/${key}: missing name`);
            if (!Number.isSafeInteger(minRank) || (minRank as number) <= 0 ||
                !Number.isSafeInteger(maxRank) || ((maxRank as number) !== -1 && (maxRank as number) < (minRank as number)))
                throw new Error(`season_ranking_reward/${key}: invalid rank interval`);
            if ((minRank as number) !== previousRank + 1) throw new Error(`season_ranking_reward/${key}: rank intervals must be contiguous`);
            previousRank = maxRank as number;
            const items: { id: number; amount: number }[] = [];
            for (let index = 1; index <= 3; index++) {
                const itemId = row[`item_${index}`], amount = row[`amount_item_${index}`];
                if (!Number.isSafeInteger(itemId) || !Number.isSafeInteger(amount) || (itemId as number) < 0 || (amount as number) < 0)
                    throw new Error(`season_ranking_reward/${key}: invalid item ${index}`);
                if ((itemId as number) === 0) {
                    if ((amount as number) !== 0) throw new Error(`season_ranking_reward/${key}: amount requires a positive item id`);
                    continue;
                }
                if (!this.items[itemId as number]) throw new Error(`season_ranking_reward/${key}: unknown item ${itemId}`);
                if ((amount as number) <= 0) throw new Error(`season_ranking_reward/${key}: item ${itemId} requires a positive amount`);
                items.push(Object.freeze({ id: itemId as number, amount: amount as number }));
            }
            if (!items.length) throw new Error(`season_ranking_reward/${key}: no reward items`);
            return Object.freeze({
                id: Number(key), name: row.name, minRank: minRank as number, maxRank: maxRank as number,
                items: Object.freeze(items),
            });
        }).sort((a, b) => a.minRank - b.minRank || a.id - b.id));
        if (previousRank !== -1) throw new Error('season_ranking_reward: last rank interval must be unbounded');

        const wheelRows = documents.wheel_reward_config;
        if (!wheelRows || Array.isArray(wheelRows) || typeof wheelRows !== 'object' || !Object.keys(wheelRows).length)
            throw new Error('wheel_reward_config: empty or invalid table');
        const wheelGroups: Record<number, { id: number; name: string; slots: WheelRewardRow[]; totalWeight: number }> = {};
        for (const [rawId, value] of Object.entries(wheelRows)) {
            if (!/^[1-9]\d*$/.test(rawId) || !value || Array.isArray(value) || typeof value !== 'object')
                throw new Error(`wheel_reward_config/${rawId}: invalid record`);
            const row = value as Record<string, unknown>;
            const groupId = row.wheel_group_id;
            const rowId = Number(rawId);
            if (!Number.isSafeInteger(groupId) || (groupId as number) <= 0 || !Number.isSafeInteger(rowId) || rowId <= 0 ||
                typeof row.wheel_group_name !== 'string' || !row.wheel_group_name.trim() ||
                !Number.isSafeInteger(row.prize_tier) || (row.prize_tier as number) <= 0 ||
                typeof row.tier_name !== 'string' || !row.tier_name.trim() ||
                !Number.isSafeInteger(row.item_id) || (row.item_id as number) <= 0 ||
                typeof row.item_name !== 'string' || !row.item_name.trim() ||
                !Number.isSafeInteger(row.item_num) || (row.item_num as number) <= 0 ||
                !Number.isSafeInteger(row.weight) || (row.weight as number) <= 0 ||
                !Number.isSafeInteger(row.slot) || (row.slot as number) < 1 || (row.slot as number) > 8 ||
                ![0, 1].includes(row.pity_guarantee as number) || ![0, 1].includes(row.is_buff as number) ||
                typeof row.remark !== 'string')
                throw new Error(`wheel_reward_config/${rawId}: invalid row`);
            if (!this.items[row.item_id as number]) throw new Error(`wheel_reward_config/${rawId}: unknown item ${row.item_id}`);
            const groupIdNumber = groupId as number;
            const group = wheelGroups[groupIdNumber] ??= {
                id: groupIdNumber,
                name: row.wheel_group_name,
                slots: [],
                totalWeight: 0,
            };
            if (group.name !== row.wheel_group_name) throw new Error(`wheel_reward_config/${rawId}: inconsistent group name`);
            group.slots.push(Object.freeze({
                wheelGroupId: groupIdNumber,
                wheelGroupName: row.wheel_group_name,
                prizeTier: row.prize_tier as number,
                tierName: row.tier_name,
                itemId: row.item_id as number,
                itemName: row.item_name,
                itemNum: row.item_num as number,
                weight: row.weight as number,
                pityGuarantee: row.pity_guarantee as 0 | 1,
                slot: row.slot as number,
                isBuff: row.is_buff as 0 | 1,
            }));
            group.totalWeight += row.weight as number;
        }
        const groupIds = Object.keys(wheelGroups).map(Number).sort((a, b) => a - b);
        if (groupIds.length !== 10) throw new Error(`wheel_reward_config: expected 10 groups, got ${groupIds.length}`);
        for (const groupId of groupIds) {
            const group = wheelGroups[groupId]!;
            group.slots = [...group.slots].sort((a, b) => a.slot - b.slot);
            if (group.slots.length !== 8 || group.slots.some((row, index) => row.slot !== index + 1))
                throw new Error(`wheel_reward_config/${groupId}: expected slots 1..8`);
            const firstPrizes = group.slots.filter(row => row.prizeTier === 1);
            if (firstPrizes.length !== 1 || firstPrizes[0]!.pityGuarantee !== 1)
                throw new Error(`wheel_reward_config/${groupId}: expected one pity-guaranteed first prize`);
        }
        const frozenGroups: Record<number, WheelRewardGroup> = {};
        for (const groupId of groupIds) {
            const group = wheelGroups[groupId]!;
            frozenGroups[groupId] = Object.freeze({
                id: group.id,
                name: group.name,
                slots: Object.freeze(group.slots),
                totalWeight: group.totalWeight,
            });
        }
        this.wheelGroups = Object.freeze(frozenGroups);
    }
    hero(id: HeroId): Readonly<HeroRow> { return this.heroes[HERO_TABLE_IDS[id]]; }
    heroPools(row: Readonly<AIRuntime>, kind: BattleKind = 'normal'): readonly (readonly HeroId[])[] {
        const fields: readonly HeroPoolField[] = kind === 'peak'
            ? CHALLENGE_HERO_POOL_FIELDS
            : NORMAL_HERO_POOL_FIELDS;
        return Object.freeze(fields.map(field => parseHeroPool(row[field], field)));
    }
    heroPool(row: Readonly<AIRuntime>, kind: BattleKind = 'normal', round = 1): readonly HeroId[] {
        const pools = this.heroPools(row, kind);
        const index = Number.isFinite(round)
            ? Math.max(0, Math.min(pools.length - 1, Math.floor(round) - 1))
            : 0;
        return pools[index]!;
    }
    level(level: number): Readonly<LevelRow> { return this.levels[Math.max(1, Math.min(this.maxHeroLevel, Number.isFinite(level) ? Math.floor(level) : 1))]; }
    canUpgrade(level: number): boolean { return !!this.levels[level]?.can_upgrade && !!this.levels[level + 1]; }
    private rankEntries(): [string, Readonly<RankRow>][] { return Object.entries(this.ranks).sort((a, b) => a[1].min_stars - b[1].min_stars); }
    private aiEntries(): [string, Readonly<AIRow>][] {
        return Object.entries(this.ai).sort((a, b) => a[1].total_star_count - b[1].total_star_count || Number(a[0]) - Number(b[0]));
    }
    difficulty(stars: number): { id: number; row: Readonly<AIRow> } {
        const value = Math.max(0, Number.isFinite(stars) ? Math.floor(stars) : 0);
        const entries = this.aiEntries();
        const selected = entries.find(([, row]) => value <= row.total_star_count) ?? entries[entries.length - 1];
        if (!selected) throw new Error('No AI difficulty config');
        return { id: Number(selected[0]), row: selected[1] };
    }
    rank(stars: number): { id: number; name: string; row: Readonly<RankRow>; ai: Readonly<AIRow> } {
        const value = Math.max(0, Number.isFinite(stars) ? Math.floor(stars) : 0);
        const [id, row] = this.rankEntries().find(([, r]) => value >= r.min_stars && (r.max_stars === -1 || value <= r.max_stars))!;
        const n = row.repeat_start + Math.floor((value - row.min_stars) / row.stars_per_division);
        return { id: Number(id), name: row.name_template.replace('{name}', row.name).replace('{n}', String(n)), row, ai: this.difficulty(value).row };
    }
    rewardText(reward: MeritReward): string { return reward.items.map(item => `${this.items[item.id].name} ×${item.amount}`).join('、'); }
    wheelGroup(id: number): Readonly<WheelRewardGroup> {
        const group = this.wheelGroups[id];
        if (!group) throw new Error(`wheel_reward_config: unknown group ${id}`);
        return group;
    }
}
