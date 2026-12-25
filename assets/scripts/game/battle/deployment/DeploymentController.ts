import { drawBattleHand } from '../../../model/battle/BattleMatch';
import { HEROES, RULES, bonusAt } from '../../../model/config/PrototypeConfig';
import type { HeroId, Point, Team } from '../../../model/battle/types';
import { insideArena, settledTokenPosition, shotWaitLimit, dragFromShot, Shot } from '../../../model/battle/ThrowMath';
import { aimStage } from '../../../model/battle/BattleFraming';
import { TURN_DURATION_SECONDS } from '../BattleSession';
import type { BattleSession } from '../BattleSession';
import type { TokenBody } from '../physics/TokenBody';
import { DEBUG } from 'cc/env';

const AI_PLAN_FRAME_BUDGET_MS = 5;

export type DeploymentPlan = Shot & { hero: HeroId };
export interface BotPlanTask {
    /** Advance within the supplied millisecond deadline; returns the final plan once ready. */
    advance(deadline: number): DeploymentPlan | null;
    cancel(): void;
}

export interface DeploymentPorts {
    clearAim(resetPouch?: boolean): void;
    cameraMoving(): boolean;
    updateIngress(): void;
    pullLimit(): number;
    aim(dx: number, dy: number): void;
    finishShot(): void;
    beginCombat(): void;
    frame(stage: ReturnType<typeof aimStage> | 'overview'): void;
    spawnPoint(): Point;
    spawnToken(team: Team, hero: HeroId, point: Point, live: boolean): TokenBody;
    createBotPlan(available: HeroId[], usedHeroes: readonly HeroId[]): BotPlanTask;
    label(key: string, text: string): void;
    toast(message: string): void;
    refreshHud(): void;
    cancelInput(): void;
    blocked(): boolean;
    launch(token: TokenBody, shot: Shot): void;
    reinforce(point: Point): void;
    prepareTurn(): void;
    introReady(): boolean;
    turnClockEnabled(): boolean;
    clockPaused(): boolean;
    shotSettled(bonuses: readonly [number, number]): void;
    turnCountdown(team: Team, remaining: number, total: number): void;
    hideTurnCountdown(): void;
    onPlayerTimeout(): boolean;
    snapshot(): object;
}
/** Per-base bonus settlement and whole-shot turn switching, independent of scene assembly. */
export class DeploymentController {
    private resting = new Map<TokenBody, number>();
    private botPlanTask?: BotPlanTask;
    constructor(private state: BattleSession, private ports: DeploymentPorts) {}
    update(dt: number): boolean {
        if (this.state.phase !== 'settling') this.resting.clear();
        if (this.botPlanTask && this.state.phase !== 'framing') this.cancelPlanning();
        if (this.updateTurnClock(dt)) return true;
        if (this.botPlanTask) { this.advanceBotPlan(); return true; }
        if (this.state.phase === 'overview') {
            this.state.timer += dt;
            if (this.ports.introReady()) this.prepareCardSelection();
        } else if (this.state.phase === 'framing' && !this.ports.cameraMoving() && !this.state.pending?.baseAppearing) {
            this.state.phase = this.state.mode === 'battle' && this.state.turn === 1 ? 'ai' : 'ready';
            this.state.timer = 0; this.ports.refreshHud();
        } else if (this.state.phase === 'cannot-turn') {
            this.state.timer += dt;
            if (this.ports.introReady()) {
                const next = this.nextPlayableTeam();
                if (next === null) { this.endDeployment(); return true; }
                this.state.turn = next;
                this.prepareTurn();
            }
        }
        if (this.state.phase === 'settling') {
            this.state.timer += dt;
            this.ports.updateIngress();
            let quiet = true;
            let bonusChanged = false;
            for (const token of this.state.tokens) if (token.launched) {
                const before = token.displayedBonus;
                token.refreshBonus(true, 'loss-only');
                const still = token.body.linearVelocity.length() < RULES.stopSpeed && Math.abs(token.body.angularVelocity) < RULES.stopAngularSpeed;
                quiet = quiet && still;
                const previous = this.resting.get(token) ?? 0;
                const held = still ? previous + dt : 0;
                this.resting.set(token, held);
                if (previous < RULES.stopHold && held >= RULES.stopHold && token.enteredArena && insideArena(token.node.position)) {
                    token.stop();
                    const added = token.refreshBonus(true);
                    if (added > 0) this.ports.reinforce(token.node.position);
                    token.settleBase();
                }
                bonusChanged = bonusChanged || token.displayedBonus !== before;
            }
            if (bonusChanged) this.ports.refreshHud();
            this.state.quiet = quiet ? this.state.quiet + dt : 0;
            if (this.state.quiet >= RULES.stopHold || this.state.timer >= this.state.shotDeadline) this.ports.finishShot();
        } else if (this.state.phase === 'ai') {
            this.state.timer += dt;
            if (this.state.lastBotPlan && this.state.timer >= 0.35) {
                const drag = dragFromShot(this.state.lastBotPlan, this.ports.pullLimit()), t = Math.min(1, (this.state.timer - 0.35) / 0.45);
                this.ports.aim(drag.x * t, drag.y * t);
                if (t === 1) { this.ports.clearAim(false); this.fire(this.state.lastBotPlan); }
            }
        } else if (this.state.phase === 'transition') {
            this.state.timer += dt;
            if (this.state.timer >= 1.2) this.ports.beginCombat();
            return true;
        }
        return this.state.phase !== 'combat' && this.state.phase !== 'finishing';
    }
    cancelPlanning(): void {
        this.botPlanTask?.cancel();
        this.botPlanTask = undefined;
    }
    private advanceBotPlan(): void {
        const task = this.botPlanTask!;
        const plan = task.advance(Date.now() + AI_PLAN_FRAME_BUDGET_MS);
        if (!plan) return;
        this.botPlanTask = undefined;
        this.state.selected = plan.hero;
        this.state.pending = this.ports.spawnToken(this.state.turn, plan.hero, this.ports.spawnPoint(), false);
        this.state.phase = 'framing';
        this.ports.label('status', `敌方选卡：${HEROES[plan.hero].name} · 发射后消耗 ${HEROES[plan.hero].cost} 点`);
        this.state.lastBotPlan = plan;
        this.ports.refreshHud();
    }
    private updateTurnClock(dt: number): boolean {
        if (!this.ports.turnClockEnabled()) {
            this.ports.hideTurnCountdown();
            return false;
        }
        if (!this.isTimedTurnPhase()) {
            this.ports.hideTurnCountdown();
            return false;
        }
        this.ports.turnCountdown(this.state.turn, this.state.turnRemaining, TURN_DURATION_SECONDS);
        if (!this.ports.introReady()) return false;
        if (this.ports.clockPaused()) return false;
        this.state.turnRemaining = Math.max(0, this.state.turnRemaining - dt);
        this.ports.turnCountdown(this.state.turn, this.state.turnRemaining, TURN_DURATION_SECONDS);
        if (this.state.turnRemaining > 0) return false;
        return this.handleTurnTimeout();
    }
    private isTimedTurnPhase(): boolean {
        return this.state.phase === 'card-selection' ||
            (this.state.turn === 0 && (this.state.phase === 'selecting' || this.state.phase === 'framing' || this.state.phase === 'ready'));
    }
    private handleTurnTimeout(): boolean {
        if (this.state.phase === 'card-selection') {
            this.finishCardSelection();
            return false;
        }
        // Only Blue has a turn timeout. Red is AI-driven and never enters this path.
        if (this.state.turn !== 0) return false;
        this.ports.cancelInput(); this.ports.clearAim();
        if (this.ports.onPlayerTimeout()) return true;
        this.discardPending();
        this.state.turn = 1;
        this.prepareTurn();
        return true;
    }
    private discardPending(): void {
        const pending = this.state.pending;
        this.state.pending = null;
        if (!pending) return;
        // Pending tokens are also registered in session.tokens so they participate in
        // contacts while mounted. Remove the same instance before destroying it, otherwise
        // combat start later visits a destroyed component and loses its node reference.
        const index = this.state.tokens.indexOf(pending);
        if (index >= 0) this.state.tokens.splice(index, 1);
        if (pending.node?.isValid) pending.node.destroy();
    }
    prepareTurn(): void {
        this.cancelPlanning();
        this.discardPending();
        this.ports.clearAim();
        this.state.selected = null; this.state.lastBotPlan = null;
        this.state.quiet = 0; this.state.timer = 0;
        if (this.state.mode === 'lab' && this.state.tokens.length >= RULES.labTokenLimit) {
            this.state.phase = 'result'; this.ports.label('status', '试验场已满，点击重置继续'); this.ports.refreshHud(); return;
        }
        const available = this.availableCards();
        if (this.state.mode === 'battle' && this.state.turn === 1) {
            if (!available.length) {
                this.cannotTurn();
                return;
            }
            // Red follows the current round's configured hero pool strictly in order.
            const hand = [available[0]];
            this.state.enemyHand = hand;
            this.state.selected = hand[0];
            this.state.phase = 'framing';
            this.botPlanTask = this.ports.createBotPlan(hand, this.state.budget.used[this.state.turn]);
            this.ports.frame(aimStage(this.state.turn));
            this.ports.label('status', '敌方正在选择出牌…');
        } else if (this.state.mode === 'battle') {
            this.state.turnRemaining = TURN_DURATION_SECONDS;
            if (!this.state.hand.length) { this.cannotTurn(); return; }
            this.state.activeCardIndex = 0;
            const hero = this.state.hand[this.state.activeCardIndex];
            this.state.selected = hero;
            this.state.pending = this.ports.spawnToken(this.state.turn, hero, this.ports.spawnPoint(), false);
            this.ports.frame(aimStage(this.state.turn)); this.state.phase = 'ready';
            this.ports.label('status', `${HEROES[hero].name} 已上弹弓 · 本局选牌已扣除 ${HEROES[hero].cost} 点`);
            this.ports.label('guide', '拖动弹弓中的英雄底座瞄准，左右滑动已选卡牌列表可切换英雄');
        } else {
            this.state.turnRemaining = TURN_DURATION_SECONDS;
            const hand = drawBattleHand(available,
                undefined);
            if (!this.state.budget.canAffordAny(this.state.turn, hand)) {
                this.cannotTurn();
                return;
            }
            this.state.hand = hand;
            this.ports.frame('overview'); this.state.phase = 'selecting';
            this.ports.label('status', this.state.turn === 0 ? '你的回合 · 请选择一张英雄卡' : '试验场红方 · 请选择英雄卡');
            this.ports.label('guide', this.state.mode === 'lab' ? '试验场不消耗行动值，可重复试投' : '实际发射后扣除行动点；选卡、取消或超时均不消耗');
        }
        this.ports.refreshHud();
    }
    prepareCardSelection(): void {
        this.cancelPlanning();
        this.discardPending();
        this.ports.clearAim();
        this.state.hand = [];
        this.state.enemyHand = [];
        this.state.draftCards = Array.from({ length: 6 }, () => null);
        this.state.selected = null;
        this.state.lastBotPlan = null;
        this.state.activeCardIndex = 0;
        this.state.timer = 0;
        this.state.quiet = 0;
        this.state.blueDraftCostsCommitted = false;
        this.state.cardSelectionPointsClaimed = false;
        this.state.cardSelectionPointBonus = Math.floor(this.state.budget.maximum[0] / 2);
        this.state.turnRemaining = TURN_DURATION_SECONDS;
        this.state.draftCandidates = this.drawCandidates();
        this.state.draftPickedCandidates = [];
        this.state.phase = 'card-selection';
        this.ports.frame('overview');
        this.ports.label('status', '每局选牌 · 从随机出现的三名英雄中选择本局出战卡牌');
        this.ports.label('guide', '点击英雄卡加入已选列表；看完广告可刷新候选、增加行动点或解锁额外卡位');
        this.ports.refreshHud();
    }
    selectCardCandidate(hero: HeroId): void {
        if (this.state.phase !== 'card-selection' || this.ports.blocked() || this.state.cardSelectionAdPending) return;
        if (!this.state.draftCandidates.includes(hero) || this.state.draftPickedCandidates.includes(hero)) return;
        if (HEROES[hero].cost > this.state.budget.remaining[0]) {
            this.ports.toast('您的粮草不足！');
            return;
        }
        const slot = this.state.draftCards.findIndex((card, index) => !card && this.state.draftCardUnlocks[index]);
        if (slot < 0) {
            this.ports.toast('上阵格子不足，请解锁！');
            return;
        }
        if (this.state.budget.select(0, hero)) {
            this.state.draftCards[slot] = hero;
            this.state.draftPickedCandidates.push(hero);
            this.ports.refreshHud();
        }
    }
    rerollCardCandidates(): void {
        if (this.state.phase !== 'card-selection') return;
        this.state.draftCandidates = this.drawCandidates();
        this.state.draftPickedCandidates = [];
        this.ports.refreshHud();
    }
    useFreeCardReroll(): boolean {
        if (this.state.phase !== 'card-selection' || this.state.cardSelectionAdPending ||
            this.state.cardSelectionFreeRerollsRemaining <= 0) return false;
        this.state.cardSelectionFreeRerollsRemaining--;
        this.state.draftCandidates = this.drawCandidates();
        this.state.draftPickedCandidates = [];
        this.ports.refreshHud();
        return true;
    }
    addCardSelectionPoints(points = this.state.cardSelectionPointBonus): void {
        if (this.state.phase !== 'card-selection' || points <= 0) return;
        this.state.budget.addPoints(0, points);
        this.ports.refreshHud();
    }
    unlockCardSelectionSlot(index: number): boolean {
        if (this.state.phase !== 'card-selection' || index < 0 || index >= this.state.draftCardUnlocks.length ||
            this.state.draftCardUnlocks[index]) return false;
        this.state.draftCardUnlocks[index] = true;
        this.ports.refreshHud();
        return true;
    }
    finishCardSelection(autoSelect = true): boolean {
        if (this.state.phase !== 'card-selection') return false;
        let selectedCount = this.state.draftCards.filter(Boolean).length;
        if (!selectedCount && autoSelect) {
            for (const [index, unlocked] of this.state.draftCardUnlocks.entries()) {
                if (!unlocked || !this.state.draftCandidates.length || selectedCount >= 2) continue;
                while (this.state.draftCandidates.length) {
                    const hero = this.state.draftCandidates.shift()!;
                    if (!this.state.budget.select(0, hero)) continue;
                    this.state.draftCards[index] = hero;
                    selectedCount++;
                    break;
                }
            }
        }
        this.state.hand = this.state.draftCards.filter((id): id is HeroId => !!id);
        if (!this.state.hand.length) {
            this.cannotTurn();
            return false;
        }
        this.state.blueDraftCostsCommitted = true;
        this.state.draftCandidates = [];
        this.ports.clearAim();
        this.prepareTurn();
        return true;
    }
    selectHandIndex(index: number): void {
        if (this.state.turn !== 0 || this.state.phase !== 'ready' ||
            !Number.isInteger(index) || index < 0 || index >= this.state.hand.length) return;
        const hero = this.state.hand[index];
        if (!this.playerDraftCostsPaid() && !this.state.budget.canAfford(0, hero)) return;
        this.discardPending();
        this.ports.clearAim();
        this.state.activeCardIndex = index;
        this.state.selected = hero;
        this.state.pending = this.ports.spawnToken(0, hero, this.ports.spawnPoint(), false);
        this.ports.frame(aimStage(0)); this.state.timer = 0;
        this.ports.label('status', `${HEROES[hero].name} 已切换到弹弓`);
        this.ports.refreshHud();
    }
    private cannotTurn(): void {
        if (this.state.mode !== 'battle') this.state.hand = [];
        this.state.phase = 'cannot-turn';
        this.ports.refreshHud();
    }
    availableCards(): HeroId[] {
        if (this.state.mode !== 'battle') {
            return this.state.budget.lineups[0].filter((h): h is HeroId => !!h);
        }
        if (this.state.turn === 1) {
            const hero = this.redSequence()[this.state.redPlayIndex];
            return hero ? [hero] : [];
        }
        if (this.playerDraftCostsPaid()) return this.state.hand.slice();
        return this.state.budget.available(this.state.turn);
    }
    selectHero(hero: HeroId): void {
        if (this.state.phase !== 'selecting' || this.ports.blocked() || !this.availableCards().includes(hero) || (this.state.mode === 'battle' && !this.state.hand.includes(hero))) return;
        this.state.selected = hero; this.ports.cancelInput();
        this.state.pending = this.ports.spawnToken(this.state.turn, hero, this.ports.spawnPoint(), false);
        this.ports.frame(aimStage(this.state.turn)); this.state.phase = 'framing'; this.state.timer = 0;
        this.ports.label('status', `${HEROES[hero].name} 已就位${this.state.mode === 'battle' ? ` · 发射后消耗 ${HEROES[hero].cost} 点行动值` : ''}`);
        this.ports.label('guide', '按住弹弓中的文字 Token，向后拖拽并松手发射'); this.ports.refreshHud();
    }
    private drawCandidates(): HeroId[] {
        const available = this.state.budget.lineups[0]
            .filter((hero): hero is HeroId => !!hero);
        if (!available.length) return [];
        const candidates = drawBattleHand(available);
        while (candidates.length < 3) {
            candidates.push(available[Math.floor(Math.random() * available.length)]);
        }
        return candidates;
    }
    private playerDraftCostsPaid(): boolean {
        return this.state.mode === 'battle' && this.state.turn === 0 &&
            this.state.blueDraftCostsCommitted;
    }
    private redSequence(): HeroId[] {
        return this.state.budget.lineups[1].filter((hero): hero is HeroId => !!hero);
    }
    private nextPlayableTeam(): Team | null {
        if (this.state.mode !== 'battle') return this.state.budget.next(this.state.turn);
        const opponent: Team = this.state.turn === 0 ? 1 : 0;
        if (this.canPlayBattleTurn(opponent)) return opponent;
        if (this.canPlayBattleTurn(this.state.turn)) return this.state.turn;
        return null;
    }
    private canPlayBattleTurn(team: Team): boolean {
        return team === 0
            ? this.state.hand.length > 0
            : !!this.redSequence()[this.state.redPlayIndex];
    }
    endDeployment(): void {
        this.state.phase = 'transition'; this.state.timer = 0;
        this.ports.label('status', '双方已无可部署卡牌 · 准备转化部队'); this.ports.refreshHud();
    }
    fire(shot: Shot): void {
        if (!this.state.pending) return;
        const token = this.state.pending; this.state.pending = null;
        // Blue pays when a card enters the per-round draft. Red consumes the next
        // current round's hero pool entry in order and does not use an action-point budget.
        if (this.state.mode === 'battle' && this.state.turn === 1) {
            const expected = this.redSequence()[this.state.redPlayIndex];
            if (expected !== token.hero) {
                this.state.pending = token;
                throw new Error(`Red must play hero ${expected ?? 'none'} before ${token.hero}`);
            }
            this.state.budget.used[1].push(token.hero);
            this.state.redPlayIndex++;
        } else if (this.state.mode === 'battle' && !this.playerDraftCostsPaid() &&
            !this.state.budget.select(this.state.turn, token.hero)) {
            this.state.pending = token;
            throw new Error(`Cannot spend action points for launched hero: ${token.hero}`);
        }
        if (this.playerDraftCostsPaid()) {
            const index = this.state.hand.indexOf(token.hero);
            if (index >= 0) this.state.hand.splice(index, 1);
            this.state.activeCardIndex = 0;
        }
        this.resting.clear();
        // Release immediately places the base below the environment; physics ingress is independent.
        this.state.lastShot = shot; this.ports.launch(token, shot);
        if (DEBUG) console.info('[Prototype] shot', JSON.stringify({team: this.state.turn, hero: token.hero, origin: token.snapshot(), ...shot}));
        this.state.phase = 'settling'; this.state.timer = 0; this.state.quiet = 0;
        this.state.shotDeadline = shotWaitLimit(this.movingSpeedEnvelope());
        this.ports.label('status', `${this.state.turn === 0 ? '蓝方' : '红方'}投掷 · 等待停稳`);
        this.ports.label('guide', `发射力度 ${Math.round(shot.power * 100)}% · 离区即减兵，每个底座停稳后独立结算增益`);
        this.ports.refreshHud();
    }
    movingSpeedEnvelope(): number {
        let energy = 0;
        for (const token of this.state.tokens) if (token.launched) {
            const speed = token.body?.linearVelocity?.length() ?? (this.state.lastShot ? Math.hypot(this.state.lastShot.vx, this.state.lastShot.vy) : 0);
            energy += speed * speed;
        }
        return Math.sqrt(energy);
    }
    finishShot(): void {
        // End the turn only after all bases settle; repair outside bases before their final bonus.
        this.resting.clear();
        for (const token of this.state.tokens) if (token.launched) token.stop();
        const launched = this.state.tokens.filter(token => token.launched);
        const occupied: Point[] = launched.filter(token => insideArena(token.node.position)).map(token => ({
            x: token.node.position.x, y: token.node.position.y,
        }));
        for (const token of launched) {
            const from = token.node.position;
            if (!insideArena(from)) {
                const to = settledTokenPosition(from, occupied);
                if (DEBUG) console.info('[Prototype] settled-boundary-fix', JSON.stringify({ id: token.id, from: { x: from.x, y: from.y }, to }));
                token.settleInArena(to); occupied.push(to);
            } else if (!token.enteredArena) token.settleInArena(from);
        }
        for (const token of this.state.tokens) if (token.launched) {
            const added = token.refreshBonus(true);
            if (added > 0) this.ports.reinforce(token.node.position);
        }
        for (const token of this.state.tokens) if (token.launched) token.settleBase();
        const snapshot = this.state.tokens.filter(token => token.launched && token.enteredArena).map(token => token.snapshot());
        const bonuses = [0, 0];
        for (const token of snapshot)
            bonuses[token.team] += bonusAt(token, this.state.zones, RULES.tokenRadius, RULES.zoneContactDepth);
        this.state.latestOutcome = `停稳：蓝方 增益×${bonuses[0]}，红方 增益×${bonuses[1]}`;
        this.ports.shotSettled(bonuses as [number, number]);
        if (DEBUG) console.info('[Prototype] settled', JSON.stringify(this.ports.snapshot()));
        this.ports.label('guide', `${this.state.latestOutcome} · 增益区同时提升兵数与属性`);
        this.state.turn = this.state.turn === 0 ? 1 : 0;
        this.ports.prepareTurn();
    }
}
