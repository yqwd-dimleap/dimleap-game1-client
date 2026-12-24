import {
    _decorator,
    Component,
    instantiate,
    Node,
    Prefab,
    Sprite,
    SpriteFrame,
    UIOpacity,
    UITransform,
} from 'cc';
import type { HeroId } from '../../../model/config/PrototypeConfig';

const SCREEN_WIDTH = 750;
const DECK_SCALE = .76;
const DECK_MAX_VISIBLE = 6;
const DECK_RIGHT_X = 332;
const DECK_LEFT_X = 40;
const DECK_ROW_Y = 46;
const DECK_SPACING_X = 72;
const DECK_ENTER_X = SCREEN_WIDTH / 2 + 100 * DECK_SCALE / 2 + 24;
const DECK_EXIT_X = DECK_LEFT_X - DECK_SPACING_X;
const DECK_ANIMATION_SECONDS = .3;

export const RED_HERO_REVEAL_INTERVAL_SECONDS = 2;

/** Number of red cards visible after the draft clock has elapsed for the given time. */
export function redHeroRevealCount(elapsedSeconds: number, total: number): number {
    const count = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0;
    const elapsed = Number.isFinite(elapsedSeconds) ? Math.max(0, elapsedSeconds) : 0;
    return Math.min(count, Math.floor((elapsed + 1e-6) / RED_HERO_REVEAL_INTERVAL_SECONDS));
}

interface DeckCard {
    hero: HeroId;
    slot: number;
    node: Node;
    fromX: number;
    toX: number;
    elapsed: number;
    duration: number;
    exiting: boolean;
}

/** Non-interactive red lineup shown during card selection and the red AI turn. */
@_decorator.ccclass('HeroDeckView')
export class HeroDeckView extends Component {
    private heroBasePrefab?: Prefab;
    private heroIcons: Partial<Record<HeroId, SpriteFrame>> = {};
    private cards: HeroId[] = [];
    private activeCards: DeckCard[] = [];
    private exitingCards: DeckCard[] = [];
    private renderedKey = '';
    private baseAnchorX = 0;
    private baseAnchorY = 0;

    initialize(prefab: Prefab, icons: Partial<Record<HeroId, SpriteFrame>>): void {
        this.dispose();
        this.heroBasePrefab = prefab;
        this.heroIcons = icons;
        this.baseAnchorX = this.node.position.x;
        this.baseAnchorY = this.node.position.y;
        this.node.active = false;
    }

    /** Keeps the deck at the same viewport position while the world camera pans or zooms. */
    alignToCamera(cameraX: number, cameraY: number, viewportScale: number): void {
        const scale = Number.isFinite(viewportScale) ? Math.max(.01, viewportScale) : 1;
        this.node.setPosition(
            cameraX + this.baseAnchorX * scale,
            cameraY + this.baseAnchorY * scale,
            this.node.position.z,
        );
        this.node.setScale(scale, scale, 1);
    }

    setCards(cards: readonly HeroId[], revealCount: number, show: boolean): void {
        const nextCards = [...cards];
        const count = Math.min(nextCards.length,
            Number.isFinite(revealCount) ? Math.max(0, Math.floor(revealCount)) : 0);
        const shownCards = nextCards.slice(0, count);
        const visibleCards = shownCards.slice(-DECK_MAX_VISIBLE);
        const visible = show && visibleCards.length > 0 && !!this.heroBasePrefab;
        const key = visible ? visibleCards.join('|') : '';
        this.cards = nextCards;
        if (this.renderedKey === key && this.node.active === visible) return;

        if (!visible || !this.heroBasePrefab) {
            this.clearCards();
            this.renderedKey = '';
            this.node.active = false;
            return;
        }

        this.renderedKey = key;
        this.node.active = true;

        const desiredSlots = new Map<HeroId, number[]>();
        visibleCards.forEach((hero, slot) => {
            const slots = desiredSlots.get(hero);
            if (slots) slots.push(slot);
            else desiredSlots.set(hero, [slot]);
        });
        const claimedSlots = new Set<number>();
        const retained: DeckCard[] = [];
        for (let index = this.activeCards.length - 1; index >= 0; index--) {
            const card = this.activeCards[index]!;
            const slot = desiredSlots.get(card.hero)?.pop();
            if (slot === undefined) {
                this.startExit(card);
                this.exitingCards.push(card);
            } else {
                card.slot = slot;
                claimedSlots.add(slot);
                this.retarget(card, this.slotX(slot, visibleCards.length), false);
                retained.push(card);
            }
        }
        this.activeCards = retained;

        let firstMissingSlot = -1;
        visibleCards.forEach((hero, slot) => {
            if (claimedSlots.has(slot)) return;
            if (firstMissingSlot < 0) firstMissingSlot = slot;
            const startX = DECK_ENTER_X + (slot - firstMissingSlot) * DECK_SPACING_X;
            this.activeCards.push(this.createCard(hero, startX,
                this.slotX(slot, visibleCards.length), slot));
        });
        this.activeCards.sort((left, right) => left.slot - right.slot);
    }

    private spacingFor(count: number): number {
        if (count <= 1) return 0;
        const fit = (DECK_RIGHT_X - DECK_LEFT_X) / (count - 1);
        return Math.min(DECK_SPACING_X, fit);
    }

    private slotX(index: number, count: number): number {
        return DECK_RIGHT_X - (count - 1 - index) * this.spacingFor(count);
    }

    update(dt: number): void {
        if (!this.node.active) return;
        for (const card of this.activeCards) this.stepCard(card, dt, false);
        for (let index = this.exitingCards.length - 1; index >= 0; index--) {
            const card = this.exitingCards[index];
            if (!this.stepCard(card, dt, true)) continue;
            this.exitingCards.splice(index, 1);
        }
    }

    dispose(): void {
        this.clearCards();
        this.heroBasePrefab = undefined;
        this.heroIcons = {};
        this.cards = [];
        this.renderedKey = '';
        if (this.node.isValid) this.node.active = false;
    }

    onDestroy(): void {
        this.dispose();
    }

    private createCard(hero: HeroId, startX: number, targetX: number, slot: number): DeckCard {
        const node = instantiate(this.heroBasePrefab!);
        node.active = true;
        node.name = `HeroRedBase_${hero}`;
        node.setScale(DECK_SCALE, DECK_SCALE, 1);
        node.setPosition(startX, DECK_ROW_Y, 0);
        this.applyLayer(node, this.node.layer);
        this.renderHeroIcon(node, hero);
        this.node.addChild(node);
        return {
            hero,
            slot,
            node,
            fromX: startX,
            toX: targetX,
            elapsed: 0,
            duration: DECK_ANIMATION_SECONDS,
            exiting: false,
        };
    }

    private retarget(card: DeckCard, targetX: number, exiting: boolean): void {
        card.fromX = card.node.position.x;
        card.toX = targetX;
        card.elapsed = 0;
        card.duration = DECK_ANIMATION_SECONDS;
        card.exiting = exiting;
    }

    private startExit(card: DeckCard): void {
        const opacity = card.node.getComponent(UIOpacity) ?? card.node.addComponent(UIOpacity);
        opacity.opacity = 255;
        this.retarget(card, DECK_EXIT_X, true);
    }

    private stepCard(card: DeckCard, dt: number, removeWhenDone: boolean): boolean {
        if (!card.node.isValid) return true;
        if (card.elapsed < card.duration) {
            card.elapsed = Math.min(card.duration, card.elapsed + Math.max(0, dt));
            const t = card.duration > 0 ? card.elapsed / card.duration : 1;
            const eased = 1 - Math.pow(1 - t, 3);
            card.node.setPosition(
                card.fromX + (card.toX - card.fromX) * eased,
                DECK_ROW_Y,
                0,
            );
            if (card.exiting) {
                const opacity = card.node.getComponent(UIOpacity);
                if (opacity) opacity.opacity = Math.round(255 * (1 - t));
            }
        }
        if (!removeWhenDone || card.elapsed < card.duration) return false;
        this.destroyCardNode(card.node);
        return true;
    }

    private clearCards(): void {
        for (const card of [...this.activeCards, ...this.exitingCards]) this.destroyCardNode(card.node);
        this.activeCards = [];
        this.exitingCards = [];
    }

    private destroyCardNode(node: Node): void {
        if (!node.isValid) return;
        node.removeFromParent();
        node.destroy();
    }

    private renderHeroIcon(node: Node, hero: HeroId): void {
        for (const name of ['icon_7', 'icon_8']) {
            const icon = node.getChildByName(name)?.getComponent(Sprite);
            if (icon) icon.enabled = true;
        }

        let art = node.getChildByName('hero_art');
        if (!art) {
            art = new Node('hero_art');
            art.layer = node.layer;
            art.addComponent(UITransform).setContentSize(44, 44);
            const sprite = art.addComponent(Sprite);
            sprite.sizeMode = Sprite.SizeMode.CUSTOM;
            art.setPosition(0, 4);
            node.addChild(art);
        }

        const sprite = art.getComponent(Sprite);
        if (!sprite) return;
        sprite.spriteFrame = this.heroIcons[hero] ?? null;
        sprite.enabled = !!sprite.spriteFrame;
    }

    private applyLayer(node: Node, layer: number): void {
        node.layer = layer;
        for (const child of node.children) this.applyLayer(child, layer);
    }
}
