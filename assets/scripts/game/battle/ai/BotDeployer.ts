import type { AIRuntime } from '../../../model/config/GameTables';
import { arenaEdges, bonusAt, Deployment, distance, HeroId, HEROES, Point, RULES, Team, Zone, ZONES } from '../../../model/config/PrototypeConfig';
import { canEnterArena, clampedPull, predictLanding, Shot, shotFromDrag } from '../../../model/battle/ThrowMath';
import type { CombatObstacle } from '../../../model/battle/CombatCollision';

export interface BotPlan extends Shot { hero: HeroId; reason: string }
export interface BotLaunchGeometry {
    maxDrag: number;
    constrain(pull: Point): Point;
    origin(pull: Point): Point;
}
interface HeroDecisionProfile {
    id: HeroId;
    sustainability: number;
    firepower: number;
    reach: number;
    mobility: number;
    cost: number;
}
const clampNumber = (value: number, minimum: number, maximum: number): number =>
    Math.max(minimum, Math.min(maximum, value));

/** Candidates use the same constrained pull, actual socket origin and damped banks as the guide. */
export function* planBotShotSteps(start: Point, tokens: Deployment[], available: HeroId[], team: Team, zones: readonly Zone[] = ZONES,
    geometry?: BotLaunchGeometry, difficulty?: Readonly<AIRuntime>, random: () => number = Math.random,
    obstacles: readonly CombatObstacle[] = [], usedHeroes: readonly HeroId[] = []): Generator<void, BotPlan, void> {
    // The caller supplies the authoritative AI pool; player unlock state must not filter it.
    available = Array.from(new Set(available));
    if (!available.length) throw new Error('Bot has no affordable cards');
    const targets = [
        ...zones.map(z => {
            const friendlyHeld = tokens.some(token => token.team === team &&
                distance(token, z) <= z.radius + RULES.tokenRadius);
            const enemyHeld = tokens.some(token => token.team !== team &&
                distance(token, z) <= z.radius + RULES.tokenRadius);
            const zoneBase = difficulty?.zone_base ?? 4;
            const bonusPoints = difficulty?.zone_bonus_points ?? 2;
            const contestBonus = difficulty?.contest_zone_bonus ?? 3;
            const value = (zoneBase + z.bonus * bonusPoints) * (friendlyHeld && !enemyHeld ? .35 : 1) +
                (enemyHeld ? contestBonus : 0);
            return {
                x: z.x, y: z.y, attack: false,
                value: Math.max(1, value),
                reason: `${enemyHeld ? '争夺敌方' : friendlyHeld ? '巩固己方' : '争夺'} +${z.bonus} 区`,
            };
        }),
        ...tokens.filter(t => t.team !== team && bonusAt(t, zones, RULES.tokenRadius, RULES.zoneContactDepth) > 0)
            .map(t => ({ x: t.x, y: t.y,
                value: ((difficulty?.zone_base ?? 4) +
                    bonusAt(t, zones, RULES.tokenRadius, RULES.zoneContactDepth) * (difficulty?.zone_bonus_points ?? 2) +
                    (difficulty?.contest_zone_bonus ?? 3)) * (difficulty?.displace_enemy_weight ?? 1),
                attack: true, reason: '撞开敌方占区 Token' })),
        { x: RULES.centerX, y: RULES.centerY, value: -100, attack: false, reason: '向场内安全部署' },
    ];
    const b = arenaEdges(RULES.tokenRadius), sign = team === 0 ? 1 : -1;
    const maxDrag = geometry?.maxDrag ?? RULES.maxDrag;
    const profiles: HeroDecisionProfile[] = available.map(hero => {
        const stats = HEROES[hero];
        const cadence = stats.attackRate > 0 ? stats.attackRate : stats.attackWait;
        return {
            id: hero,
            sustainability: stats.hp * stats.count,
            firepower: stats.damage * stats.count / Math.max(.25, cadence),
            reach: stats.range,
            mobility: stats.speed,
            cost: stats.cost,
        };
    });
    const maxSustainability = Math.max(...profiles.map(profile => profile.sustainability));
    const maxFirepower = Math.max(...profiles.map(profile => profile.firepower));
    const maxReach = Math.max(1, ...profiles.map(profile => profile.reach));
    const maxMobility = Math.max(...profiles.map(profile => profile.mobility));
    const usage = new Map<HeroId, number>();
    for (const hero of usedHeroes) usage.set(hero, (usage.get(hero) ?? 0) + 1);
    // Aim/power error already rise at low ranks. Reuse them as bounded selection spread:
    // weak AI experiments more, while high-rank AI stays close to its best plan.
    const selectionNoise = clampNumber(.08 + (difficulty?.aim_error_deg ?? 8) / 20 +
        (difficulty?.power_error_ratio ?? .1) * .6, .08, .65);
    const repeatPenalty = 2.2 + (1 - selectionNoise) * 2.2;
    // Card variety is separate from aiming accuracy: high difficulty still aims well,
    // but does not always open with the same hero.
    const heroRandomSpread = 2.1 + selectionNoise * 1.6;
    const targetRandomSpread = .35 + selectionNoise * 2.4;
    const heroBias = new Map(available.map(hero => [hero, (random() - .5) * heroRandomSpread]));
    const targetBias = targets.map(() => (random() - .5) * targetRandomSpread);
    const tacticalScore = (profile: HeroDecisionProfile, attackTarget: boolean): number => {
        const zoneFocus = clampNumber(((difficulty?.zone_base ?? 4) + (difficulty?.zone_bonus_points ?? 2)) / 4, .7, 2);
        const displacementFocus = clampNumber(difficulty?.displace_enemy_weight ?? 1, 0, 2);
        const sustainabilityWeight = (attackTarget ? .55 : 1.15) * zoneFocus;
        const firepowerWeight = (attackTarget ? 1.2 : .72) * Math.max(.7, displacementFocus);
        const reachWeight = attackTarget ? .9 : .55;
        const mobilityWeight = attackTarget ? .95 : .3;
        const costPenalty = (profile.cost - 1) * .07;
        return (profile.sustainability / maxSustainability * sustainabilityWeight +
            profile.firepower / maxFirepower * firepowerWeight +
            profile.reach / maxReach * reachWeight +
            profile.mobility / maxMobility * mobilityWeight - costPenalty) * 1.8;
    };
    let best: BotPlan | undefined, bestScore = -Infinity;
    for (let targetIndex = 0; targetIndex < targets.length; targetIndex++) {
        const target = targets[targetIndex];
        const heroScores = new Map<HeroId, number>();
        for (const profile of profiles) {
            const repetitions = usage.get(profile.id) ?? 0;
            heroScores.set(profile.id, tacticalScore(profile, target.attack) +
                (heroBias.get(profile.id) ?? 0) - repetitions * repeatPenalty);
        }
        for (const bank of [0, -1, 1]) {
            if (bank && RULES.wallRestitution < .01) continue;
            const tx = bank === 0 ? target.x : 2 * (bank < 0 ? b.left : b.right) - target.x;
            const dx = tx - start.x, dy = target.y - start.y, length = Math.hypot(dx, dy);
            if (!length || dy * sign <= 0 || Math.abs(dy) / length < Math.cos(RULES.maxLaunchAngle * Math.PI / 180)) continue;
            for (let sample = 0; sample <= 20; sample++) {
                yield;
                const power = sample / 20, drag = RULES.minDrag + power * (maxDrag - RULES.minDrag);
                const request = { x: dx / length * drag, y: dy / length * drag };
                const pull = geometry ? geometry.constrain(request) : clampedPull(request.x, request.y, team, maxDrag);
                const shot = shotFromDrag(pull.x, pull.y, team, maxDrag);
                if (!shot) continue;
                const origin = geometry ? geometry.origin(pull) : { x: start.x - pull.x, y: start.y - pull.y };
                if (!canEnterArena(origin, shot)) continue;
                const prediction = predictLanding(origin, shot, target.attack ? target : undefined, obstacles);
                const miss = target.attack ? prediction.closest : distance(prediction.end, target);
                let score = target.value + (targetBias[targetIndex] ?? 0) - miss * .12 - (bank ? 1.8 : 0);
                for (const token of tokens) {
                    // Approximate obstructions; full token-contact prediction remains Box2D's job.
                    const progress = ((token.x - origin.x) * dx + (token.y - origin.y) * dy) / (length * length);
                    if (progress > .05 && progress < .9 && distance(token, { x: origin.x + progress * dx, y: origin.y + progress * dy }) < 90)
                        score += token.team === team
                            ? -10
                            : (bonusAt(token, zones, RULES.tokenRadius, RULES.zoneContactDepth) > 0 ? 2 : -3);
                }
                if (tokens.some(t => t.team === team && distance(t, target) < 90)) score -= 9;
                for (const profile of profiles) {
                    const candidateScore = score + (heroScores.get(profile.id) ?? 0);
                    if (candidateScore <= bestScore) continue;
                    bestScore = candidateScore;
                    best = {
                        ...shot, hero: profile.id,
                        reason: `${HEROES[profile.id].name} · ${HEROES[profile.id].role} · ${bank ? '借墙反弹 · ' : ''}${target.reason}`,
                    };
                }
            }
        }
    }
    if (!best) {
        // Keep turn flow valid even for an unusable GM combination; settlement brings an outside base inside.
        const shot = shotFromDrag(0, sign * maxDrag, team, maxDrag)!;
        const hero = profiles.reduce((current, candidate) =>
            tacticalScore(candidate, false) > tacticalScore(current, false) ? candidate : current, profiles[0]).id;
        best = { ...shot, hero, reason: '满力向场内试投（请检查速度与阻尼）' };
    }
    if (difficulty) {
        const angle = (random() * 2 - 1) * difficulty.aim_error_deg * Math.PI / 180;
        const strength = 1 + (random() * 2 - 1) * difficulty.power_error_ratio;
        const length = (RULES.minDrag + best.power * (maxDrag - RULES.minDrag)) * strength;
        const speed = Math.hypot(best.vx, best.vy);
        const requested = { x: (best.vx * Math.cos(angle) - best.vy * Math.sin(angle)) / speed * length,
            y: (best.vx * Math.sin(angle) + best.vy * Math.cos(angle)) / speed * length };
        const pull = geometry ? geometry.constrain(requested) : clampedPull(requested.x, requested.y, team, maxDrag);
        const perturbed = shotFromDrag(pull.x, pull.y, team, maxDrag);
        if (perturbed) best = { ...perturbed, hero: best.hero, reason: best.reason };
    }
    return best;
}

/** Synchronous wrapper for callers that still need the complete plan immediately. */
export function planBotShot(start: Point, tokens: Deployment[], available: HeroId[], team: Team, zones: readonly Zone[] = ZONES,
    geometry?: BotLaunchGeometry, difficulty?: Readonly<AIRuntime>, random: () => number = Math.random,
    obstacles: readonly CombatObstacle[] = [], usedHeroes: readonly HeroId[] = []): BotPlan {
    const steps = planBotShotSteps(start, tokens, available, team, zones, geometry, difficulty, random, obstacles, usedHeroes);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
}
