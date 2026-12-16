import type { HeroId } from './types';

export const BATTLE_HAND_SIZE = 3;

export interface BattleHandCard {
    readonly id: HeroId;
    readonly cost: number;
    readonly tier: 1 | 2 | 3 | 4;
}

interface ScoredHand {
    readonly cards: readonly BattleHandCard[];
    readonly highTier: number;
    readonly midTier: number;
    readonly cost: number;
}

function shuffle<T>(values: T[], random: () => number): T[] {
    for (let i = values.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [values[i], values[j]] = [values[j], values[i]];
    }
    return values;
}

function combinations(cards: readonly BattleHandCard[]): BattleHandCard[][] {
    const result: BattleHandCard[][] = [];
    for (let a = 0; a < cards.length - 2; a++) {
        for (let b = a + 1; b < cards.length - 1; b++) {
            for (let c = b + 1; c < cards.length; c++) {
                result.push([cards[a], cards[b], cards[c]]);
            }
        }
    }
    return result;
}

function score(cards: readonly BattleHandCard[]): ScoredHand {
    return {
        cards,
        highTier: cards.filter(card => card.tier >= 3).length,
        midTier: cards.filter(card => card.tier === 2).length,
        cost: cards.reduce((total, card) => total + card.cost, 0),
    };
}

function compareScore(a: ScoredHand, b: ScoredHand): number {
    return b.highTier - a.highTier || b.midTier - a.midTier || b.cost - a.cost;
}

/**
 * Draw three distinct lineup heroes. With an action-point budget, prefer hands
 * that fit the budget while maximizing high-tier heroes and budget utilization.
 */
export function drawRankedBattleHand(
    cards: readonly BattleHandCard[],
    actionPoints?: number,
    random: () => number = Math.random,
): HeroId[] {
    const unique = Array.from(new Map(cards.map(card => [card.id, card])).values());
    if (actionPoints === undefined || !Number.isFinite(actionPoints)) {
        return shuffle([...unique], random).slice(0, BATTLE_HAND_SIZE).map(card => card.id);
    }

    const affordable = unique.filter(card => card.cost <= actionPoints);
    if (affordable.length <= BATTLE_HAND_SIZE) {
        return shuffle(affordable, random).map(card => card.id);
    }

    const allHands = combinations(affordable);
    const fittingHands = allHands.filter(hand => hand.reduce((total, card) => total + card.cost, 0) <= actionPoints);
    // Short lineups with several expensive heroes can have no three-card hand that
    // fits the total budget. Keep three choices, prioritizing the strongest cards.
    const candidates = (fittingHands.length ? fittingHands : allHands).map(score);
    candidates.sort(compareScore);
    const best = candidates[0];
    const tied = candidates.filter(candidate => compareScore(candidate, best) === 0);
    const chosen = tied[Math.floor(random() * tied.length)];
    return shuffle([...chosen.cards], random).map(card => card.id);
}
