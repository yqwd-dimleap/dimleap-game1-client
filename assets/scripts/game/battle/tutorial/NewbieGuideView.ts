import {
    _decorator,
    BlockInputEvents,
    Button,
    Component,
    instantiate,
    isValid,
    Label,
    Node,
    sp,
    UITransform,
    Vec3,
} from 'cc';

const { ccclass } = _decorator;
const STEP_COUNT = 9;
const MASK_WIDTH = 900;
const MASK_HEIGHT = 1650;
const HAND_OFFSET_Y = -50;
const TYPE_INTERVAL = 0.04;
const PUNCTUATION_PAUSE = 0.12;

@ccclass('NewbieGuideView')
export class NewbieGuideView extends Component {
    private content: Node[] = [];
    private background?: Node;
    private guideBasePosition = new Vec3();
    private mask?: Node;
    private maskPanels: Node[] = [];
    private ownedMaskPanels: Node[] = [];
    private hand?: Node;
    private handData?: sp.SkeletonData;
    private finger?: Node;
    private fingerData?: sp.SkeletonData;
    private typingLabel?: Label;
    private typingCharacters: string[] = [];
    private typingIndex = 0;
    private typingClock = 0;
    private typingDelay = TYPE_INTERVAL;
    private typingComplete?: () => void;
    private autoHideRemaining?: number;
    private explanationComplete?: () => void;
    private fullText = new Map<Label, string>();
    private layer = 0;
    private disposed = false;

    initialize(
        mask: Node,
        handData: sp.SkeletonData,
        fingerData: sp.SkeletonData,
    ): void {
        this.mask = mask;
        this.handData = handData;
        this.fingerData = fingerData;
        this.layer = this.node.layer;

        const background = this.node.getChildByName('guide_bg');
        if (!background) throw new Error('NewbieGuide missing guide_bg');
        this.background = background;
        this.guideBasePosition.set(background.position);
        this.content = Array.from({ length: STEP_COUNT }, (_, index) => {
            const step = index + 1;
            const node = this.node.getChildByPath(`guide_bg/content${step}`);
            if (!node) throw new Error(`NewbieGuide missing content${step}`);
            node.active = false;
            const label = node.getComponent(Label);
            if (!label) throw new Error(`NewbieGuide content${step} requires Label`);
            this.fullText.set(label, label.string);
            return node;
        });

        this.initializeMaskPanels(mask);

        const parent = this.node.parent;
        if (!parent) throw new Error('NewbieGuide requires a parent');
        const hand = this.createSkeletonNode('NewbieGuideHand', handData);
        parent.addChild(hand);
        this.hand = hand;

        const finger = this.createSkeletonNode('NewbieGuideFinger', fingerData);
        parent.addChild(finger);
        this.finger = finger;

        this.node.active = false;
        mask.active = false;
        this.setLayer(hand, this.layer);
        this.setLayer(finger, this.layer);
    }

    showForcedStep(stepIndex: number, target: Node, padding = 8): void {
        this.showStep(stepIndex);
        this.prepareForcedMask(target, padding);
        this.keepGuideClearOf(target);
        this.showMotion(this.hand, this.handData, 'dian', true, target.worldPosition, HAND_OFFSET_Y);
        this.hideMotion(this.finger);
    }

    showSwipeGuide(stepIndex: number, target: Node): void {
        this.showStep(stepIndex);
        this.keepGuideClearOf(target);
        this.hideMask();
        this.hideMotion(this.finger);
        this.showMotion(this.hand, this.handData, 'hua', true, target.worldPosition, HAND_OFFSET_Y);
    }

    showSlingGuide(stepIndex: number, target: Node): void {
        this.showStep(stepIndex);
        this.keepGuideClearOf(target);
        this.hideMask();
        this.hideMotion(this.hand);
        this.showMotion(this.finger, this.fingerData, 'attack', true, target.worldPosition);
    }

    showExplanation(
        stepIndex: number,
        holdAfterTyping: number,
        onComplete?: () => void,
        avoidTarget?: Node,
    ): void {
        this.hideMask();
        this.hideMotion(this.hand);
        this.hideMotion(this.finger);
        this.showStep(stepIndex, () => {
            this.autoHideRemaining = Math.max(0, holdAfterTyping);
        });
        if (avoidTarget) this.keepGuideClearOf(avoidTarget);
        this.explanationComplete = onComplete;
    }

    hideGuide(): void {
        this.stopTyping();
        this.autoHideRemaining = undefined;
        this.explanationComplete = undefined;
        this.node.active = false;
        this.hideMask();
        this.hideMotion(this.hand);
        this.hideMotion(this.finger);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.teardown(true);
    }

    onDestroy(): void {
        if (!this.disposed) {
            this.disposed = true;
            this.teardown(false);
        }
    }

    private initializeMaskPanels(mask: Node): void {
        const backdrop = mask.getChildByName('Backdrop') ?? mask;
        this.maskPanels = [backdrop];
        for (let index = 1; index < 4; index++) {
            const clone = instantiate(backdrop);
            clone.name = `Backdrop_${index + 1}`;
            mask.addChild(clone);
            this.setLayer(clone, this.layer);
            this.maskPanels.push(clone);
            this.ownedMaskPanels.push(clone);
        }
        for (const panel of this.maskPanels) {
            const block = panel.getComponent(BlockInputEvents) ?? panel.addComponent(BlockInputEvents);
            block.enabled = true;
            const button = panel.getComponent(Button);
            if (button) button.enabled = false;
        }
    }

    private createSkeletonNode(name: string, data: sp.SkeletonData): Node {
        const node = new Node(name);
        node.layer = this.layer;
        node.addComponent(UITransform);
        const skeleton = node.addComponent(sp.Skeleton);
        skeleton.skeletonData = data;
        skeleton.setAnimationCacheMode(sp.Skeleton.AnimationCacheMode.REALTIME);
        node.active = false;
        return node;
    }

    private prepareForcedMask(target: Node, padding: number): void {
        const mask = this.mask;
        const maskTransform = mask?.getComponent(UITransform);
        const targetTransform = target.getComponent(UITransform);
        if (!mask || !maskTransform || !targetTransform || !target.activeInHierarchy) {
            this.applyCutout();
            if (mask) mask.active = true;
            return;
        }

        const box = targetTransform.getBoundingBoxToWorld();
        const corners = [
            new Vec3(box.xMin, box.yMin, 0),
            new Vec3(box.xMin, box.yMax, 0),
            new Vec3(box.xMax, box.yMin, 0),
            new Vec3(box.xMax, box.yMax, 0),
        ].map(point => maskTransform.convertToNodeSpaceAR(point));
        const halfWidth = MASK_WIDTH / 2;
        const halfHeight = MASK_HEIGHT / 2;
        const xMin = Math.max(-halfWidth, Math.min(...corners.map(point => point.x)) - padding);
        const xMax = Math.min(halfWidth, Math.max(...corners.map(point => point.x)) + padding);
        const yMin = Math.max(-halfHeight, Math.min(...corners.map(point => point.y)) - padding);
        const yMax = Math.min(halfHeight, Math.max(...corners.map(point => point.y)) + padding);
        this.applyCutout(xMin < xMax && yMin < yMax ? { xMin, xMax, yMin, yMax } : undefined);
        mask.active = true;
    }

    private keepGuideClearOf(target: Node): void {
        const background = this.background;
        const backgroundTransform = background?.getComponent(UITransform);
        const targetTransform = target.getComponent(UITransform);
        if (!background || !backgroundTransform || !targetTransform) return;
        const guideBox = backgroundTransform.getBoundingBoxToWorld();
        const targetBox = targetTransform.getBoundingBoxToWorld();
        const overlapsHorizontally = targetBox.xMax > guideBox.xMin && targetBox.xMin < guideBox.xMax;
        const overlapsVertically = targetBox.yMax > guideBox.yMin && targetBox.yMin < guideBox.yMax;
        if (!overlapsHorizontally || !overlapsVertically) return;
        const shift = targetBox.yMax - guideBox.yMin + 16;
        if (shift > 0) {
            background.setPosition(
                this.guideBasePosition.x,
                this.guideBasePosition.y + shift,
                this.guideBasePosition.z,
            );
        }
    }

    private applyCutout(hole?: { xMin: number; xMax: number; yMin: number; yMax: number }): void {
        const halfWidth = MASK_WIDTH / 2;
        const halfHeight = MASK_HEIGHT / 2;
        const panels = hole ? [
            [-halfWidth, hole.xMin, -halfHeight, halfHeight],
            [hole.xMax, halfWidth, -halfHeight, halfHeight],
            [hole.xMin, hole.xMax, -halfHeight, hole.yMin],
            [hole.xMin, hole.xMax, hole.yMax, halfHeight],
        ] : [[-halfWidth, halfWidth, -halfHeight, halfHeight]];
        this.maskPanels.forEach((panel, index) => {
            const rect = panels[index];
            if (!rect) {
                panel.active = false;
                return;
            }
            const [xMin, xMax, yMin, yMax] = rect;
            if (xMax - xMin <= 0.01 || yMax - yMin <= 0.01) {
                panel.active = false;
                return;
            }
            const transform = panel.getComponent(UITransform);
            if (!transform) {
                panel.active = false;
                return;
            }
            transform.setAnchorPoint(0.5, 0.5);
            transform.setContentSize(xMax - xMin, yMax - yMin);
            panel.setPosition((xMin + xMax) / 2, (yMin + yMax) / 2, 0);
            panel.active = true;
        });
    }

    private hideMask(): void {
        if (this.mask?.isValid) this.mask.active = false;
    }

    private showMotion(
        node: Node | undefined,
        data: sp.SkeletonData | undefined,
        animation: string,
        loop: boolean,
        worldPosition: Readonly<Vec3>,
        offsetY = 0,
    ): void {
        if (!node || !data) return;
        node.active = true;
        node.setWorldPosition(worldPosition.x, worldPosition.y + offsetY, worldPosition.z);
        const skeleton = node.getComponent(sp.Skeleton);
        if (!skeleton) return;
        skeleton.skeletonData = data;
        skeleton.setAnimationCacheMode(sp.Skeleton.AnimationCacheMode.REALTIME);
        skeleton.paused = false;
        skeleton.timeScale = 1;
        skeleton.clearTracks();
        skeleton.setToSetupPose();
        if (!skeleton.findAnimation(animation)) {
            throw new Error(`Tutorial spine animation missing: ${animation}`);
        }
        skeleton.setAnimation(0, animation, loop);
    }

    private hideMotion(node: Node | undefined): void {
        if (!node?.isValid) return;
        const skeleton = node.getComponent(sp.Skeleton);
        skeleton?.clearTracks();
        node.active = false;
    }

    private teardown(destroyOwnedNodes: boolean): void {
        this.stopTyping();
        this.autoHideRemaining = undefined;
        this.explanationComplete = undefined;
        if (destroyOwnedNodes) {
            for (const panel of this.ownedMaskPanels) if (panel.isValid) panel.destroy();
            if (this.hand?.isValid) this.hand.destroy();
            if (this.finger?.isValid) this.finger.destroy();
        }
        this.maskPanels = [];
        this.ownedMaskPanels = [];
        this.mask = undefined;
        this.hand = undefined;
        this.handData = undefined;
        this.finger = undefined;
        this.fingerData = undefined;
        this.background = undefined;
        this.fullText?.clear();
        this.content = [];
    }

    update(dt: number): void {
        const elapsed = Math.max(0, Math.min(dt, 0.1));
        if (this.typingLabel) {
            this.typingClock += elapsed;
            while (this.typingLabel && this.typingClock >= this.typingDelay) {
                this.typingClock -= this.typingDelay;
                this.revealNextCharacter();
            }
        }
        if (this.autoHideRemaining === undefined) return;
        this.autoHideRemaining -= elapsed;
        if (this.autoHideRemaining > 0) return;
        const complete = this.explanationComplete;
        this.autoHideRemaining = undefined;
        this.explanationComplete = undefined;
        this.hideGuide();
        complete?.();
    }

    private showStep(index: number, onTypingComplete?: () => void): void {
        if (index < 0 || index >= this.content.length) {
            throw new Error(`NewbieGuide step out of range: ${index + 1}`);
        }
        this.autoHideRemaining = undefined;
        this.explanationComplete = undefined;
        this.node.active = true;
        if (this.background) {
            this.background.active = true;
            this.background.setPosition(this.guideBasePosition);
        }
        this.content.forEach((node, current) => {
            node.active = current === index;
        });
        const label = this.content[index].getComponent(Label);
        if (label) this.startTyping(label, onTypingComplete);
    }

    private startTyping(label: Label, onComplete?: () => void): void {
        this.stopTyping();
        const full = this.fullText.get(label) ?? label.string;
        this.fullText.set(label, full);
        this.typingCharacters = Array.from(full);
        this.typingIndex = 0;
        this.typingClock = 0;
        this.typingDelay = TYPE_INTERVAL;
        this.typingLabel = label;
        this.typingComplete = onComplete;
        label.string = '';
        if (!this.typingCharacters.length) this.finishTyping();
    }

    private revealNextCharacter(): void {
        const label = this.typingLabel;
        if (!label || !isValid(label, true) || this.typingIndex >= this.typingCharacters.length) {
            this.finishTyping();
            return;
        }
        const character = this.typingCharacters[this.typingIndex++];
        label.string += character;
        if (this.typingIndex >= this.typingCharacters.length) {
            this.finishTyping();
            return;
        }
        this.typingDelay = /[，。！？；：\n]/.test(character)
            ? PUNCTUATION_PAUSE
            : TYPE_INTERVAL;
    }

    private finishTyping(): void {
        const label = this.typingLabel;
        if (label && this.fullText.has(label)) {
            label.string = this.fullText.get(label)!;
        }
        const complete = this.typingComplete;
        this.typingLabel = undefined;
        this.typingCharacters = [];
        this.typingIndex = 0;
        this.typingClock = 0;
        this.typingDelay = TYPE_INTERVAL;
        this.typingComplete = undefined;
        complete?.();
    }

    private stopTyping(): void {
        this.typingLabel = undefined;
        this.typingCharacters = [];
        this.typingIndex = 0;
        this.typingClock = 0;
        this.typingDelay = TYPE_INTERVAL;
        this.typingComplete = undefined;
    }

    private setLayer(node: Node, layer: number): void {
        node.layer = layer;
        for (const child of node.children) this.setLayer(child, layer);
    }
}
