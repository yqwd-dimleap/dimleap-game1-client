import {
    _decorator,
    Button,
    Color,
    Component,
    instantiate,
    Label,
    Node,
    Prefab,
    Sprite,
    SpriteFrame,
} from 'cc';
import { ViewNodes } from '../../../ui/binding/ViewNodes';
import { HEROES, HeroId } from '../../../model/config/PrototypeConfig';
import { ToastService } from '../../../ui/common/ToastService';
import { BattleCardFrames, BattleCardView } from './BattleCardView';

const COUNTDOWN_NORMAL_COLOR = new Color(255, 255, 255, 255);
const COUNTDOWN_URGENT_COLOR = new Color(255, 0, 0, 255);
const COUNTDOWN_URGENT_SECONDS = 9;

export type DraftRewardKind = 'points' | 'reroll' | 'unlock';

export interface BattleHandActions {
    selectCandidate(hero: HeroId): void;
    watchRewarded(action: DraftRewardKind, cardIndex?: number): Promise<boolean>;
    freeReroll(): void;
    startBattle(): void;
}

@_decorator.ccclass('BattleHandPanel')
export class BattleHandPanel extends Component {
    private ui!: ViewNodes;
    private actions?: BattleHandActions;
    private icons: Partial<Record<HeroId, SpriteFrame>> = {};
    private frames: BattleCardFrames = {};
    private candidates: BattleCardView[] = [];
    private selectedCardViews: BattleCardView[] = [];
    private selectedCardNodes: Node[] = [];
    private draftCandidates: HeroId[] = [];
    private selectedSlots: Node[] = [];
    private lockButtons: Node[] = [];
    private lockSlots: number[] = [];
    private bindings: (() => void)[] = [];
    private busy = false;
    private remaining = 0;
    private buttonAddPoints?: Node;
    private buttonRefresh?: Node;
    private buttonFreeRefresh?: Node;
    private buttonStart?: Node;
    private addPointsLabel?: Label;
    private countdownLabel?: Label;

    initialize(actions: BattleHandActions, cardPrefab: Prefab, icons: Partial<Record<HeroId, SpriteFrame>>,
        frames: BattleCardFrames): void {
        this.dispose();
        this.ui = new ViewNodes(this.node);
        this.actions = actions;
        this.icons = icons;
        this.frames = frames;
        this.countdownLabel = this.ui.at('select_card/left_time', Label);
        for (let index = 0; index < 3; index++) {
            const node = this.ui.path(`select_card/BattleCard_${index + 1}`);
            const view = node.getComponent(BattleCardView);
            if (!view) throw new Error(`BattleHand requires BattleCard_${index + 1}/BattleCardView`);
            view.initialize(() => {
                const hero = this.draftCandidates[index];
                if (hero && !this.busy) this.actions?.selectCandidate(hero);
            });
            this.candidates.push(view);
        }

        for (let index = 0; index < 6; index++) {
            const slot = this.ui.path(`cards_info/bg/card_${index + 1}`);
            slot.setScale(1, 1, 1);
            const card = instantiate(cardPrefab);
            this.applyUILayer(card, slot.layer);
            card.setScale(.65, .65, 1);
            slot.addChild(card);
            card.active = false;
            const view = card.getComponent(BattleCardView);
            if (!view) throw new Error(`BattleHand requires BattleCard model for card_${index + 1}`);
            const button = card.getComponent(Button);
            if (button) button.interactable = false;
            this.selectedCardViews.push(view);
            this.selectedCardNodes.push(card);
            this.selectedSlots.push(slot);
        }
        for (let index = 0; index < 4; index++) {
            this.lockButtons.push(this.ui.path(`cards_info/bg/btn_unlock_${index + 1}`));
        }

        this.buttonAddPoints = this.ui.path('cards_info/btn_add');
        this.buttonAddPoints.active = false;
        this.buttonRefresh = this.ui.path('select_card/btn_refresh');
        this.buttonFreeRefresh = this.ui.path('select_card/btn_free');
        this.buttonStart = this.ui.path('cards_info/btn_start');
        this.addPointsLabel = this.ui.at('cards_info/btn_add/Label', Label);
        this.bindClick(this.buttonAddPoints, () => this.runReward('points'));
        this.bindClick(this.buttonRefresh, () => this.runReward('reroll'));
        this.bindClick(this.buttonFreeRefresh, () => {
            if (!this.busy) this.actions?.freeReroll();
        });
        this.lockButtons.forEach((node, index) => {
            this.bindClick(node, () => {
                const slot = this.lockSlots[index];
                if (slot !== undefined) void this.runReward('unlock', slot);
            });
        });
        this.bindClick(this.buttonStart, () => {
            if (!this.busy) this.actions?.startBattle();
        });
    }

    refreshDraft(
        candidates: readonly HeroId[],
        pickedCandidates: readonly HeroId[],
        selectedCards: readonly (HeroId | null)[],
        unlockedCards: readonly boolean[],
        levels: Partial<Record<HeroId, number>>,
        points: number,
        maximum: number,
        remaining: number,
        adPending: boolean,
        pointsClaimed: boolean,
        freeRerollsRemaining: number,
        pointBonus: number,
    ): void {
        this.node.active = true;
        this.ui.path('cards_info').active = true;
        this.ui.path('select_card').active = true;
        this.ui.at('cards_info/LeftActionPoint', Label).string = `${points}/${maximum}`;
        this.busy = adPending;
        this.remaining = remaining;
        this.draftCandidates = [...candidates];
        const picked = new Set(pickedCandidates);
        this.candidates.forEach((view, index) => {
            const hero = candidates[index];
            view.node.active = !!hero;
            if (hero) {
                const selected = picked.has(hero);
                view.render(hero, levels[hero] ?? 1, this.icons[hero] ?? null,
                    !this.busy && !selected, this.frames, selected);
            }
        });
        this.lockSlots = [];
        this.lockButtons.forEach(node => { node.active = false; });
        this.selectedSlots.forEach((slot, index) => {
            const unlocked = !!unlockedCards[index];
            const hero = selectedCards[index];
            slot.active = unlocked;
            const card = this.selectedCardViews[index];
            if (card) card.node.active = unlocked && !!hero;
            if (hero) this.renderSelectedCard(index, hero, levels[hero] ?? 1);
            if (!unlocked) {
                const lock = this.lockButtons[this.lockSlots.length];
                if (lock) {
                    lock.setPosition(slot.getPosition());
                    lock.active = true;
                    this.lockSlots.push(index);
                }
            }
        });
        const canAffordUnselected = candidates.some(hero =>
            !picked.has(hero) && HEROES[hero].cost <= remaining);
        const showAddPoints = pointsClaimed || remaining <= 2 || !canAffordUnselected;
        if (this.buttonAddPoints) this.buttonAddPoints.active = showAddPoints;
        if (this.addPointsLabel && pointBonus > 0) this.addPointsLabel.string = `粮草+${pointBonus}`;
        this.setButtonEnabled(this.buttonAddPoints, !this.busy && !pointsClaimed);
        this.setSpriteGrayscale(this.buttonAddPoints, pointsClaimed);
        if (this.buttonFreeRefresh) {
            this.buttonFreeRefresh.active = freeRerollsRemaining > 0;
            this.setButtonEnabled(this.buttonFreeRefresh, !this.busy);
        }
        if (this.buttonRefresh) {
            this.buttonRefresh.active = freeRerollsRemaining <= 0;
            this.setButtonEnabled(this.buttonRefresh, !this.busy);
        }
        this.setButtonEnabled(this.buttonStart, !this.busy);
    }

    hide(): void {
        if (this.node.isValid) this.node.active = false;
    }

    setCountdown(remaining: number): void {
        const label = this.countdownLabel;
        if (!label?.isValid) return;
        const seconds = Math.max(0, Math.ceil(Number.isFinite(remaining) ? remaining : 0));
        label.node.active = true;
        label.string = `${seconds}s`;
        label.color = seconds <= COUNTDOWN_URGENT_SECONDS
            ? COUNTDOWN_URGENT_COLOR
            : COUNTDOWN_NORMAL_COLOR;
    }

    hideCountdown(): void {
        if (this.countdownLabel?.isValid) this.countdownLabel.node.active = false;
    }

    get candidateTarget(): Node | undefined {
        return this.candidates.find((view, index) => {
            if (!view.node.activeInHierarchy) return false;
            const hero = this.draftCandidates[index];
            if (!hero || HEROES[hero].cost > this.remaining) return false;
            return view.getComponent(Button)?.interactable === true;
        })?.node;
    }

    get unlockTarget(): Node | undefined {
        return this.lockButtons.find(node => node.activeInHierarchy);
    }

    get refreshTarget(): Node | undefined {
        if (this.buttonFreeRefresh?.activeInHierarchy) return this.buttonFreeRefresh;
        return this.buttonRefresh?.activeInHierarchy ? this.buttonRefresh : undefined;
    }

    get startTarget(): Node | undefined {
        return this.buttonStart?.activeInHierarchy ? this.buttonStart : undefined;
    }

    dispose(): void {
        this.hideCountdown();
        this.bindings.splice(0).forEach(unbind => unbind());
        this.candidates.forEach(view => view.dispose());
        this.selectedCardViews.forEach(view => view.dispose());
        for (const node of this.selectedCardNodes) {
            if (!node.isValid) continue;
            node.removeFromParent();
            node.destroy();
        }
        this.candidates = [];
        this.selectedCardViews = [];
        this.selectedCardNodes = [];
        this.selectedSlots = [];
        this.lockButtons = [];
        this.lockSlots = [];
        this.draftCandidates = [];
        this.actions = undefined;
        this.busy = false;
        this.remaining = 0;
        this.countdownLabel = undefined;
    }

    onDestroy(): void { this.dispose(); }

    private bindClick(node: Node, callback: () => void): void {
        const click = (): void => callback();
        node.on(Button.EventType.CLICK, click);
        this.bindings.push(() => { if (node.isValid) node.off(Button.EventType.CLICK, click); });
    }

    private async runReward(action: DraftRewardKind, cardIndex?: number): Promise<void> {
        if (this.busy || !this.actions) return;
        this.busy = true;
        try {
            const completed = await this.actions.watchRewarded(action, cardIndex);
            if (!completed) ToastService.show('完整观看广告后才能领取奖励');
        } catch (error) {
            ToastService.show(`广告暂不可用：${error instanceof Error ? error.message : String(error)}`);
        } finally {
            this.busy = false;
        }
    }

    private setButtonEnabled(node: Node | undefined, enabled: boolean): void {
        const button = node?.getComponent(Button);
        if (button) button.interactable = enabled;
    }

    private setSpriteGrayscale(node: Node | undefined, grayscale: boolean): void {
        const sprite = node?.getComponent(Sprite);
        if (sprite) sprite.grayscale = grayscale;
    }

    private renderSelectedCard(index: number, heroId: HeroId, level: number): void {
        this.selectedCardViews[index]?.render(heroId, level, this.icons[heroId] ?? null, false, this.frames);
    }

    private applyUILayer(node: Node, layer: number): void {
        node.layer = layer;
        for (const child of node.children) this.applyUILayer(child, layer);
    }
}
