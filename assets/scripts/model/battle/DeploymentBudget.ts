import { HeroId, HEROES, RULES, Team } from '../config/PrototypeConfig';

/** Each side starts with its configured action points. Cards may be reused on later turns while points remain. */
export class DeploymentBudget {
    readonly maximum: [number, number];
    readonly remaining: number[];
    readonly used: HeroId[][] = [[], []];
    readonly lineups: (HeroId | null)[][];
    constructor(blue: readonly (HeroId | null)[], red: readonly (HeroId | null)[],
        actionPoints: readonly [number, number] = [RULES.actionPoints, RULES.actionPoints]) {
        const normalize = (value: number, fallback: number): number =>
            Number.isFinite(value) ? Math.max(6, Math.min(12, Math.floor(value))) : fallback;
        this.maximum = [normalize(actionPoints[0], RULES.actionPoints), normalize(actionPoints[1], RULES.actionPoints)];
        this.remaining = [this.maximum[0], this.maximum[1]];
        // The player lineup and AI difficulty pool are already the authority on what
        // each side may deploy. Initial unlock state must not remove advanced heroes.
        this.lineups = [
            blue.slice(0, 8).map(id => id && HEROES[id] ? id : null),
            red.map(id => id && HEROES[id] ? id : null),
        ];
    }
    canAfford(team: Team, hero: HeroId): boolean {
        return this.lineups[team].includes(hero) && !!HEROES[hero] && HEROES[hero].cost <= this.remaining[team];
    }
    canAffordAny(team: Team, hand: readonly HeroId[]): boolean {
        return hand.some(hero => this.canAfford(team, hero));
    }
    available(team: Team): HeroId[] {
        return this.lineups[team].filter((id): id is HeroId => !!id && this.canAfford(team, id));
    }
    select(team: Team, hero: HeroId): boolean {
        if (!this.available(team).includes(hero)) return false;
        this.remaining[team] -= HEROES[hero].cost; this.used[team].push(hero); return true;
    }
    addPoints(team: Team, points: number): void {
        const value = Math.max(0, Math.floor(points));
        this.maximum[team] += value;
        this.remaining[team] += value;
    }
    get complete(): boolean { return !this.available(0).length && !this.available(1).length; }
    next(after: Team): Team | null {
        const opponent: Team = after === 0 ? 1 : 0;
        return this.available(opponent).length ? opponent : this.available(after).length ? after : null;
    }
}
