import { Button, instantiate, isValid, Node, Prefab, SpriteFrame, UITransform, Vec3, sp } from 'cc';
import { HeroId, DEPLOYABLE_HERO_IDS } from '../../model/config/PrototypeConfig';
import { GameTables, HERO_TABLE_IDS } from '../../model/config/GameTables';
import { HeroProgressStore, MAX_LINEUP_SLOTS, heroStats } from '../../model/hero/HeroProgress';
import { HeroCardArt, HeroCardView } from './HeroCardView';
import { LineupHeroCardView } from './LineupHeroCardView';
import { HeroReplaceView } from './HeroReplaceView';
import { HeroDetailView } from './HeroDetailView';
import { HeroLevelUpDetailView } from './HeroLevelUpDetailView';
import { HeroSelectView } from './HeroSelectView';
import type { ModalPresenter } from '../common/ModalHost';
import { ToastService } from '../common/ToastService';
import { AudioService } from '../../audio/AudioService';

export interface HeroOverlayPrefabs {
    select: Prefab;
    detail: Prefab;
    levelUp: Prefab;
}

export interface HeroCollectionAssets {
    card: Prefab;
    lineup: Prefab;
    replace: Prefab;
    icons: (SpriteFrame | null)[];
    cardArt?: HeroCardArt;
    preview: (id: HeroId) => Promise<sp.SkeletonData>;
    loadOverlays: () => Promise<HeroOverlayPrefabs>;
    showRewardedAd: () => Promise<boolean>;
}

/** Owns instances of the authored templates, while the store owns saved progression. */
export class HeroCollectionPanel {
    private static readonly NAV_GAP = 17;
    private selected: HeroId | null = null;
    private cards: HeroCardView[] = [];
    private slots: { root: Node; node: Node; card: LineupHeroCardView }[] = [];
    private listeners: (() => void)[] = [];
    private owned: Node[] = [];
    private selectionNode?: Node;
    private detailNode?: Node;
    private levelUpNode?: Node;
    private replaceNode?: Node;
    private selection?: HeroSelectView;
    private detail?: HeroDetailView;
    private levelUp?: HeroLevelUpDetailView;
    private replaceView?: HeroReplaceView;
    private preview?: HeroCardView;
    private overlays?: Promise<HeroOverlayPrefabs>;
    private openRequest = 0;
    private message = '';
    private disposed = false;
    private actionPending = false;
    private adPending = false;
    private placementPending = false;
    private replacingId: HeroId | null = null;
    private scrollNode?: Node;
    private scrollTransform?: UITransform;
    private scrollMaskTransform?: UITransform;
    private scrollBarTransform?: UITransform;
    private readonly replaceSource = new Vec3();

    constructor(readonly node: Node, private store: HeroProgressStore,
        private assets: HeroCollectionAssets, private modals: ModalPresenter) {
        const content = node.getChildByPath('ScrollView/view/content');
        if (!content) throw new Error('HeroCollection requires ScrollView/view/content');
        const scrollNode = this.scrollNode = node.getChildByName('ScrollView') ?? undefined;
        const scrollTransform = this.scrollTransform = scrollNode?.getComponent(UITransform) ?? undefined;
        const scrollMaskTransform = this.scrollMaskTransform =
            scrollNode?.getChildByName('view')?.getComponent(UITransform) ?? undefined;
        const scrollBarTransform = this.scrollBarTransform =
            scrollNode?.getChildByName('scrollBar')?.getComponent(UITransform) ?? undefined;
        if (!scrollNode || !scrollTransform || !scrollMaskTransform) {
            throw new Error('HeroCollection requires a measured ScrollView/view');
        }
        this.bindUnlockControls();
        this.ensureReplaceOverlay();
        DEPLOYABLE_HERO_IDS.forEach((id, i) => {
            const card = instantiate(assets.card);
            content.addChild(card);
            this.owned.push(card);
            card.name = `Card_${id}`;
            card.setPosition(-270 + i % 4 * 180, -128 - Math.floor(i / 4) * 240);
            const view = card.getComponent(HeroCardView);
            if (!view) throw new Error('HeroCard requires HeroCardView');
            view.initialize(() => this.open(id, card), {
                start: (point, source) => this.beginReplace(id, point, source),
                move: point => this.moveReplace(point),
                end: point => { void this.finishReplace(point); },
                cancel: () => this.cancelReplace(),
            });
            this.cards.push(view);
        });
        content.getComponent(UITransform)!.setContentSize(750,
            Math.max(900, Math.ceil(DEPLOYABLE_HERO_IDS.length / 4) * 240));
        for (let i = 0; i < MAX_LINEUP_SLOTS; i++) {
            const slot = node.getChildByPath(`shangzhen_node/Lineup${i + 1}`);
            if (!slot) throw new Error(`Missing lineup slot ${i + 1}`);
            const card = instantiate(assets.lineup);
            slot.addChild(card);
            this.owned.push(card);
            card.setPosition(0, 0);
            const view = card.getComponent(LineupHeroCardView);
            if (!view) throw new Error('GoBattleHeroCard requires LineupHeroCardView');
            this.slots.push({ root: slot, node: card, card: view });
            const click = (): void => {
                const id = this.store.snapshot().lineup[i];
                if (id) {
                    AudioService.playButton();
                    this.open(id, slot);
                }
            };
            slot.on(Button.EventType.CLICK, click);
            this.listeners.push(() => { if (isValid(slot, true)) slot.off(Button.EventType.CLICK, click); });
        }
        this.bindLineupAdUnlocks();
        this.layout();
        this.refresh();
    }

    /** Extend only the scroll viewport on taller screens; the authored top stays fixed. */
    layout(): void {
        const scrollNode = this.scrollNode, scroll = this.scrollTransform;
        if (this.disposed || !isValid(scrollNode, true) || !scroll) return;
        const parentTransform = scrollNode.parent?.getComponent(UITransform);
        const nav = this.findBottomNav();
        const navTransform = nav?.getComponent(UITransform);
        if (!parentTransform || !navTransform) return;

        const scrollBox = scroll.getBoundingBoxToWorld();
        const navBox = navTransform.getBoundingBoxToWorld();
        const top = parentTransform.convertToNodeSpaceAR(
            new Vec3(scrollBox.x + scrollBox.width * 0.5, scrollBox.y + scrollBox.height, 0));
        const navTop = parentTransform.convertToNodeSpaceAR(
            new Vec3(navBox.x + navBox.width * 0.5, navBox.y + navBox.height, 0));
        const height = Math.max(1, top.y - navTop.y - HeroCollectionPanel.NAV_GAP);
        if (Math.abs(scroll.height - height) < 0.5) return;

        scroll.setContentSize(scroll.width, height);
        this.scrollMaskTransform?.setContentSize(scroll.width, height);
        this.scrollBarTransform?.setContentSize(this.scrollBarTransform.width, height);
        scrollNode.setPosition(scrollNode.position.x, top.y - height * 0.5, scrollNode.position.z);
    }

    private findBottomNav(): Node | undefined {
        for (let ancestor = this.node.parent; ancestor; ancestor = ancestor.parent) {
            const nav = ancestor.getChildByName('BottomNav');
            if (nav) return nav;
        }
        return undefined;
    }

    private ensureReplaceOverlay(): void {
        const node = this.replaceNode = instantiate(this.assets.replace);
        this.node.addChild(node);
        this.owned.push(node);
        node.active = false;
        const view = this.replaceView = node.getComponent(HeroReplaceView) ?? node.addComponent(HeroReplaceView);
        view.initialize(id => this.assets.preview(id));
    }

    private beginReplace(id: HeroId, point: Vec3, source: Node): void {
        if (this.disposed || this.placementPending || !this.replaceNode || !this.replaceView) return;
        if (!this.store.isUnlocked(id)) {
            ToastService.show('英雄未解锁');
            return;
        }
        this.hide();
        this.replacingId = id;
        this.replaceSource.set(point);
        this.modals.open(this.replaceNode, { bounds: this.replaceNode.getChildByName('Backdrop') ?? undefined });
        const lineup = this.store.snapshot().lineup;
        const available = lineup.map((_, index) => this.store.isLineupSlotUnlocked(index));
        this.replaceView.show(id, lineup, available, point, this.replaceSource);
    }

    private moveReplace(point: Vec3): void {
        if (!this.replacingId || this.placementPending) return;
        this.replaceView?.moveTo(point);
    }

    private async finishReplace(point: Vec3): Promise<void> {
        const id = this.replacingId, view = this.replaceView;
        if (!id || !view || this.placementPending) return;
        view.moveTo(point);
        const index = view.targetIndex;
        if (index < 0) { this.cancelReplace(); return; }
        this.placementPending = true;
        const result = await this.store.place(id, index);
        this.placementPending = false;
        if (this.disposed || this.replacingId !== id) return;
        this.message = result.message;
        ToastService.show(result.message);
        this.closeReplaceOverlay();
        this.refresh();
    }

    private cancelReplace(force = false): void {
        if (this.placementPending && !force) return;
        if (!this.replacingId && !this.replaceNode?.active) return;
        this.closeReplaceOverlay();
    }

    private closeReplaceOverlay(): void {
        this.replacingId = null;
        this.replaceView?.hide();
        if (this.replaceNode) this.modals.close(this.replaceNode);
    }

    private bindUnlockControls(): void {
        for (const name of ['btn_test_open', 'btn_test_close']) {
            const button = this.node.getChildByName(name);
            // Cloud progression is the only authority; legacy all-unlock controls are retired.
            if (button) button.active = false;
        }
    }

    private bindLineupAdUnlocks(): void {
        for (let index = 0; index < 2; index++) {
            const button = this.node.getChildByPath(`shangzhen_node/btn_unlock_${index + 1}`);
            if (!button) continue;
            const click = (): void => {
                void this.unlockLineupSlot(index + 6);
            };
            button.on(Button.EventType.CLICK, click);
            this.listeners.push(() => { if (isValid(button, true)) button.off(Button.EventType.CLICK, click); });
        }
    }

    private async unlockLineupSlot(index: number): Promise<void> {
        if (this.disposed || this.adPending || this.actionPending || this.store.isLineupSlotUnlocked(index)) return;
        this.adPending = true;
        try {
            const completed = await this.assets.showRewardedAd();
            if (!completed) {
                ToastService.show('完整观看广告后才能解锁上阵位');
                return;
            }
            const result = this.store.unlockLineupSlot(index);
            this.message = result.message;
            ToastService.show(result.message);
        } catch (error) {
            ToastService.show(`广告暂不可用：${error instanceof Error ? error.message : String(error)}`);
        } finally {
            this.adPending = false;
            if (!this.disposed) this.refresh();
        }
    }

    setVisualAssets(icons: (SpriteFrame | null)[], cardArt?: HeroCardArt): void {
        if (this.disposed) return;
        this.assets.icons = icons;
        this.assets.cardArt = cardArt;
        this.refresh();
    }

    warmOverlays(): Promise<HeroOverlayPrefabs> {
        if (!this.overlays) this.overlays = this.assets.loadOverlays();
        return this.overlays;
    }

    private open(id: HeroId, anchor: Node): void {
        if (!this.store.isUnlocked(id)) {
            ToastService.show('英雄未解锁');
            return;
        }
        void this.openAsync(id, anchor);
    }

    private async openAsync(id: HeroId, anchor: Node): Promise<void> {
        if (this.disposed) return;
        const request = ++this.openRequest;
        this.hide();
        this.selected = id;
        this.message = '';
        this.refresh();
        try {
            const overlays = await this.warmOverlays();
            if (this.disposed || request !== this.openRequest || this.selected !== id || !isValid(anchor, true)) return;
            this.ensureOverlayInstances(overlays);
            if (!this.selectionNode) return;
            this.modals.open(this.selectionNode, {
                anchor,
                bounds: this.selectionNode.getChildByName('bg') ?? undefined,
            });
            this.refresh();
        } catch (error) {
            if (!this.disposed && request === this.openRequest) {
                this.selected = null;
                this.refresh();
                console.warn('[Heroes] selection UI load failed:', error);
            }
        }
    }

    private ensureOverlayInstances(prefabs: HeroOverlayPrefabs): void {
        if (this.selection || this.detail) return;
        const selectionNode = this.selectionNode = instantiate(prefabs.select);
        this.node.addChild(selectionNode);
        this.owned.push(selectionNode);
        selectionNode.active = false;
        const selection = this.selection = selectionNode.getComponent(HeroSelectView) ?? undefined;
        if (!selection) throw new Error('HeroSelect requires HeroSelectView');
        selection.initialize(() => this.openDetail(), () => { void this.act('select'); }, () => { void this.act('remove'); });
        const preview = instantiate(this.assets.card);
        selectionNode.addChild(preview);
        this.owned.push(preview);
        preview.setPosition(0, 0);
        preview.setSiblingIndex(1);
        const previewButton = preview.getComponent(Button);
        if (previewButton) previewButton.interactable = false;
        this.preview = preview.getComponent(HeroCardView) ?? undefined;

        const detailNode = this.detailNode = instantiate(prefabs.detail);
        this.node.addChild(detailNode);
        this.owned.push(detailNode);
        detailNode.active = false;
        const detail = this.detail = detailNode.getComponent(HeroDetailView) ?? undefined;
        if (!detail) throw new Error('HeroDetail requires HeroDetailView');
        detail.initialize(() => this.modals.close(detailNode), () => { void this.upgradeSelected(); });

        const levelUpNode = this.levelUpNode = instantiate(prefabs.levelUp);
        this.node.addChild(levelUpNode);
        this.owned.push(levelUpNode);
        levelUpNode.active = false;
        const levelUp = this.levelUp = levelUpNode.getComponent(HeroLevelUpDetailView) ?? undefined;
        if (!levelUp) throw new Error('HeroLevelUpDetail requires HeroLevelUpDetailView');
        levelUp.initialize(() => this.modals.close(levelUpNode));
        this.refresh();
    }

    private openDetail(): void {
        if (!this.selected || !this.detailNode || !this.detail || this.disposed) return;
        if (this.levelUpNode) this.modals.close(this.levelUpNode);
        const bounds = this.detailNode.getChildByName('bg');
        if (!bounds) return;
        this.modals.open(this.detailNode, { bounds });
        const id = this.selected;
        void this.detail.loadPreview(() => this.assets.preview(id));
    }

    private async upgradeSelected(): Promise<void> {
        if (!this.selected || this.disposed || this.actionPending) return;
        const id = this.selected, previousLevel = this.store.level(id), wasUnlocked = this.store.isUnlocked(id);
        this.actionPending = true;
        const result = wasUnlocked ? await this.store.upgrade(id) : await this.store.unlock(id);
        this.actionPending = false;
        if (this.disposed || this.selected !== id) return;
        this.message = result.message;
        this.refresh();
        if (result.ok && wasUnlocked && this.store.level(id) > previousLevel) this.showLevelUp(id, previousLevel, this.store.level(id));
    }

    private showLevelUp(id: HeroId, previousLevel: number, currentLevel: number): void {
        const levelUpNode = this.levelUpNode, levelUp = this.levelUp;
        if (!levelUpNode || !levelUp) return;
        const hero = heroStats(id, currentLevel);
        levelUp.render(hero, previousLevel, currentLevel);
        const bounds = levelUpNode.getChildByName('bg') ?? undefined;
        this.modals.open(levelUpNode, {
            bounds,
            closed: () => {
                const selected = this.selected;
                if (selected) void this.detail?.loadPreview(() => this.assets.preview(selected));
            },
        });
        levelUp.playEntrance();
        void levelUp.loadPreview(id, () => this.assets.preview(id));
    }

    private async act(action: 'select' | 'remove'): Promise<void> {
        if (!this.selected || this.disposed || this.actionPending) return;
        this.actionPending = true;
        const result = await this.store[action](this.selected);
        this.actionPending = false;
        if (this.disposed) return;
        this.message = result.message;
        this.refresh();
        if (result.ok) this.hide();
    }

    refresh(): void {
        if (this.disposed) return;
        const progress = this.store.snapshot();
        // Keep card instances bound to their heroes; only their display positions change.
        const sortedIds = [...DEPLOYABLE_HERO_IDS].sort((a, b) =>
            Number(progress.heroes[b].unlocked) - Number(progress.heroes[a].unlocked) ||
            GameTables.current.hero(b).tier - GameTables.current.hero(a).tier ||
            progress.heroes[b].level - progress.heroes[a].level ||
            HERO_TABLE_IDS[a] - HERO_TABLE_IDS[b]);
        const positions = new Map(sortedIds.map((id, index) => [id, index]));
        const onField = new Set(progress.lineup.filter((id): id is HeroId => !!id));
        DEPLOYABLE_HERO_IDS.forEach((id, i) => {
            const position = positions.get(id)!;
            this.cards[i].node.setPosition(-270 + position % 4 * 180, -128 - Math.floor(position / 4) * 240);
            this.cards[i].node.setSiblingIndex(position);
            this.cards[i].render(heroStats(id, progress.heroes[id].level), progress.heroes[id],
                this.assets.icons[i] ?? null, this.assets.cardArt, undefined, onField.has(id));
        });
        progress.lineup.forEach((id, i) => {
            const slot = this.slots[i];
            const unlocked = this.store.isLineupSlotUnlocked(i);
            slot.root.active = unlocked;
            // Empty slots keep their placement root active, but the authored default
            // 刀兵 artwork must not leak into the lineup until a hero is assigned.
            slot.node.active = unlocked && !!id;
            if (id) slot.card.render(id, progress.heroes[id].level,
                this.assets.icons[DEPLOYABLE_HERO_IDS.indexOf(id)] ?? null);
        });
        for (let index = 0; index < 2; index++) {
            const button = this.node.getChildByPath(`shangzhen_node/btn_unlock_${index + 1}`);
            if (button) button.active = !this.store.isLineupSlotUnlocked(index + 6);
        }
        if (!this.selected) return;
        const id = this.selected;
        const icon = this.assets.icons[DEPLOYABLE_HERO_IDS.indexOf(id)] ?? null;
        this.selection?.render(progress.lineup.includes(id),
            progress.lineup.some((value, index) => value === null && this.store.isLineupSlotUnlocked(index)));
        this.preview?.render(heroStats(id, progress.heroes[id].level), progress.heroes[id], icon,
            this.assets.cardArt, undefined, onField.has(id));
        this.detail?.render(heroStats(id, progress.heroes[id].level), progress.heroes[id], progress.coins, this.message);
    }

    hide(): void {
        this.cancelReplace(true);
        if (this.levelUpNode) this.modals.close(this.levelUpNode);
        if (this.detailNode) this.modals.close(this.detailNode);
        if (this.selectionNode) this.modals.close(this.selectionNode);
        this.selected = null;
    }

    destroy(): void {
        if (this.disposed) return;
        this.openRequest++;
        this.hide();
        this.disposed = true;
        this.cancelReplace();
        this.listeners.splice(0).forEach(off => off());
        this.cards.forEach(card => card.dispose());
        this.preview?.dispose();
        this.selection?.dispose();
        this.detail?.dispose();
        this.levelUp?.dispose();
        this.replaceView?.dispose();
        this.owned.splice(0).forEach(node => { if (isValid(node, true)) node.destroy(); });
        this.cards = [];
        this.slots = [];
        this.replaceNode = undefined;
        this.replaceView = undefined;
        this.overlays = undefined;
        this.scrollNode = undefined;
        this.scrollTransform = undefined;
        this.scrollMaskTransform = undefined;
        this.scrollBarTransform = undefined;
    }
}
