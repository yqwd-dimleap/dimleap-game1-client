import { RULES, ZONES } from '../../model/config/PrototypeConfig';
import type { HeroId, Zone, Team } from '../../model/battle/types';
import { DeploymentBudget } from '../../model/battle/DeploymentBudget';
import { STARTER_LINEUP } from '../../model/hero/HeroProgress';
import type { Shot } from '../../model/battle/ThrowMath';
import type { CombatObstacle } from '../../model/battle/CombatCollision';
import type { TokenBody } from './physics/TokenBody';

export type BattlePhase = 'loading' | 'building' | 'overview' | 'card-selection' | 'selecting' | 'framing' | 'ready' | 'settling' | 'ai' | 'cannot-turn' | 'transition' | 'combat' | 'finishing' | 'result';
export type BattleMode = 'lab' | 'battle';
export const TURN_DURATION_SECONDS = 30;
export const MAX_PLAYER_TIMEOUTS = 3;
/** Per-scene state shared by the deployment coordinator, combat runner and presentation adapter. */
export class BattleSession {
    phase: BattlePhase = 'loading';
    mode: BattleMode = 'battle';
    mapId = '';
    zones: readonly Zone[] = ZONES;
    obstacles: readonly CombatObstacle[] = [];
    tokens: TokenBody[] = [];
    pending: TokenBody | null = null;
    turn: Team = 0;
    selected: HeroId | null = null;
    hand: HeroId[] = [];
    enemyHand: HeroId[] = [];
    draftCandidates: HeroId[] = [];
    draftCards: (HeroId | null)[] = Array.from({ length: 6 }, () => null);
    draftCardUnlocks: boolean[] = [true, true, false, false, false, false];
    activeCardIndex = 0;
    cardSelectionAdPending = false;
    cardSelectionPointsClaimed = false;
    cardSelectionFreeRerollUsed = false;
    cardSelectionPointBonus = 0;
    blueDraftCostsCommitted = false;
    budget = new DeploymentBudget(STARTER_LINEUP, STARTER_LINEUP);
    timer = 0;
    quiet = 0;
    lastBotPlan: Shot | null = null;
    lastShot: Shot | null = null;
    shotDeadline = RULES.maxShotSeconds;
    turnRemaining = TURN_DURATION_SECONDS;
    playerTimeouts = 0;
    latestOutcome = '';
}
