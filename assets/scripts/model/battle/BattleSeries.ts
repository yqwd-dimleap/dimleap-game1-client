import type { BattleKind, Team } from './types';

export type RoundWinner = Team | 'draw';
/** Keep the finished battlefield visible before opening the authored round-settlement panel. */
export const ROUND_SETTLEMENT_DELAY = 1;
export const SERIES_WINS_BY_KIND: Readonly<Record<BattleKind, number>> = Object.freeze({ normal: 2, peak: 3 });
export const DRAFT_SLOT_COUNT = 6;
/** Card-selection slots open by default; the remainder unlock through rewarded ads. */
export const DEFAULT_DRAFT_UNLOCK_COUNT: Readonly<Record<BattleKind, number>> =
    Object.freeze({ normal: 3, peak: 5 });
/** Free card rerolls shared across the whole series. */
export const DEFAULT_FREE_REROLL_COUNT: Readonly<Record<BattleKind, number>> =
    Object.freeze({ normal: 1, peak: 3 });

export function seriesWinsRequired(kind: BattleKind): number {
    return SERIES_WINS_BY_KIND[kind] ?? SERIES_WINS_BY_KIND.normal;
}

export function defaultDraftSlotUnlocks(kind: BattleKind = 'normal'): boolean[] {
    const unlocked = DEFAULT_DRAFT_UNLOCK_COUNT[kind] ?? DEFAULT_DRAFT_UNLOCK_COUNT.normal;
    return Array.from({ length: DRAFT_SLOT_COUNT }, (_, index) => index < unlocked);
}

export function defaultFreeDraftRerolls(kind: BattleKind = 'normal'): number {
    return DEFAULT_FREE_REROLL_COUNT[kind] ?? DEFAULT_FREE_REROLL_COUNT.normal;
}

/** Authored life icons in the order they are hit, from full life to empty. */
export function roundIconSlots(maxLives: number): readonly number[] {
    return maxLives >= 3 ? [0, 1, 2] : [1, 2];
}

/** Map a remaining-life count to the authored round_* icon hit in that state. */
export function roundIconIndexForLife(maxLives: number, life: number): number {
    const slots = roundIconSlots(maxLives);
    const boundedLives = Math.max(1, Math.min(maxLives, Math.floor(life)));
    return slots[maxLives - boundedLives] ?? slots[0];
}

/** Authored life icons still visible for a remaining-life count. */
export function visibleRoundIconSlots(maxLives: number, lives: number): readonly number[] {
    const slots = roundIconSlots(maxLives);
    const boundedLives = Math.max(0, Math.min(maxLives, Math.floor(lives)));
    return slots.slice(maxLives - boundedLives);
}

export interface RoundResolution {
    round: number;
    winner: Team;
    replay: boolean;
    score: readonly [number, number];
    seriesWinner: Team | null;
    seriesComplete: boolean;
}

/** Remaining lives at the start of the round just resolved, for settlement presentation only. */
export function livesBeforeRound(
    remaining: readonly [number, number],
    winner: RoundWinner,
    maxLives = 2,
): readonly [number, number] {
    return [
        Math.min(maxLives, remaining[0] + (winner === 1 ? 1 : 0)),
        Math.min(maxLives, remaining[1] + (winner === 0 ? 1 : 0)),
    ];
}

/** Best-of-N series. A round draw is awarded to the player (blue team). */
export class BattleSeries {
    private round = 1;
    private wins: [number, number] = [0, 0];
    private firstTeam: Team = 0;
    private winsRequired = 2;

    constructor(firstTeam?: Team) {
        this.firstTeam = firstTeam ?? (Math.random() < 0.5 ? 0 : 1);
    }

    get currentRound(): number { return this.round; }
    get startingTeam(): Team { return (this.round % 2 === 1 ? this.firstTeam : (this.firstTeam === 0 ? 1 : 0)); }
    get score(): readonly [number, number] { return [this.wins[0], this.wins[1]]; }
    get maxLives(): number { return this.winsRequired; }
    get lives(): readonly [number, number] {
        return [this.winsRequired - this.wins[1], this.winsRequired - this.wins[0]];
    }
    get complete(): boolean { return this.wins[0] >= this.winsRequired || this.wins[1] >= this.winsRequired; }
    get winner(): Team | null {
        return this.wins[0] >= this.winsRequired ? 0 : this.wins[1] >= this.winsRequired ? 1 : null;
    }

    setWinsRequired(value: number): void {
        if (!Number.isSafeInteger(value) || value < 1 || value > 3) throw new Error(`Invalid wins required: ${value}`);
        this.winsRequired = value;
    }

    reset(firstTeam: Team = Math.random() < 0.5 ? 0 : 1): void {
        this.round = 1;
        this.wins = [0, 0];
        this.firstTeam = firstTeam;
    }

    record(winner: RoundWinner): RoundResolution {
        const round = this.round;
        const resolvedWinner: Team = winner === 'draw' ? 0 : winner;
        this.wins[resolvedWinner]++;
        const seriesWinner = this.winner;
        const seriesComplete = seriesWinner !== null;
        if (!seriesComplete) this.round++;
        return { round, winner: resolvedWinner, replay: false, score: this.score, seriesWinner, seriesComplete };
    }
}
