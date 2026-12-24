import { BattleKind, HeroId } from './types';
import { GameTables } from '../config/GameTables';
import { drawRankedBattleHand, type BattleHandCard } from './BattleHand';
/** Local opponent simulation; one identity is reused throughout matching, VS and battle. */
export interface MatchIdentity { nickname: string; avatar: number }
export interface BattleMatch { startedAt: number; blue: MatchIdentity; red: MatchIdentity }
/** Matching (including opponent lock) takes 2s; the complete VS clip takes another 2s. */
export const MATCH_TIMING = Object.freeze({ matching: 2, lock: 0.15, vs: 2, vsHold: 1.5, candidate: 0.12 });
export const MATCH_ANIMATIONS: Readonly<Record<BattleKind, string>> = Object.freeze({
    normal: 'pipeizhong',
    peak: 'juezhan_pipeizhong',
});
export function matchAnimationForBattle(kind: BattleKind = 'normal'): string {
    return MATCH_ANIMATIONS[kind] ?? MATCH_ANIMATIONS.normal;
}
export function matchSearchWait(startedAt: number, now = Date.now()): number {
    return Math.max(0, MATCH_TIMING.matching - MATCH_TIMING.lock - Math.max(0, now - startedAt) / 1000);
}
export function createMatchOpponent(random = Math.random): MatchIdentity {
    const names = ['长坂小将', '桃园来客', '江东游侠', '卧龙听雨', '赤壁东风', '常山少年', '虎牢守将', '洛阳行者'];
    return { nickname: names[Math.floor(random() * names.length)] + String(100 + Math.floor(random() * 900)), avatar: 1 + Math.floor(random() * 8) };
}
export function createBattleMatch(random = Math.random, now = Date.now(), player: MatchIdentity = { nickname: '我方', avatar: 1 }): BattleMatch {
    return { startedAt: now, blue: { nickname: player.nickname, avatar: player.avatar }, red: createMatchOpponent(random) };
}
/** Sample three distinct heroes; battle hands also respect the remaining action points. */
export function drawBattleHand(
    available: readonly HeroId[],
    actionPoints?: number,
    random = Math.random,
): HeroId[] {
    const cards: BattleHandCard[] = available.map(id => {
        const hero = GameTables.current.hero(id);
        if (hero.tier !== 1 && hero.tier !== 2 && hero.tier !== 3 && hero.tier !== 4)
            throw new Error(`Unsupported hero card tier: ${id}/${hero.tier}`);
        return { id, cost: hero.action_point_cost, tier: hero.tier };
    });
    return drawRankedBattleHand(cards, actionPoints, random);
}
