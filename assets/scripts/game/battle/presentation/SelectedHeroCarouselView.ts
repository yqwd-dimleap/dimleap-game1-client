import {
    _decorator,
    Camera,
    Component,
    EventMouse,
    EventTouch,
    input,
    Input,
    instantiate,
    Node,
    Prefab,
    screen,
    ScrollView,
    Sprite,
    SpriteFrame,
    Tween,
    tween,
    UITransform,
    Vec2,
    Vec3,
} from 'cc';
import type { HeroId } from '../../../model/config/PrototypeConfig';

interface NativeTouchPoint {
    clientX?: number;
    clientY?: number;
}

interface NativeTouchEvent {
    touches?: readonly NativeTouchPoint[];
    changedTouches?: readonly NativeTouchPoint[];
}

const CAROUSEL_CONTENT_OFFSET_X = 50;
const CAROUSEL_ITEM_WIDTH = 92;
const CAROUSEL_MIN_WIDTH = 330;
const CAROUSEL_SLIDE_DISTANCE = 28;
const SWIPE_THRESHOLD = 28;
const TWO_CARD_POSITION_X = 330;
const THREE_OR_MORE_CARD_POSITION_X = 220;
const GESTURE_HIT_PADDING = 16;

/** Cyclic selected-hero list owned by the blue slingshot in BattleWorld. */
@_decorator.ccclass('SelectedHeroCarouselView')
export class SelectedHeroCarouselView extends Component {
    private heroBasePrefab?: Prefab;
    private heroIcons: Partial<Record<HeroId, SpriteFrame>> = {};
    private selectedCards: HeroId[] = [];
    private selectedCardIndex = 0;
    private onSelectedCardChange?: (index: number) => void;
    private swipeStart?: Vec2;
    private swipeEnd?: Vec2;
    private slideDirection = 0;
    private gestureNodes: Node[] = [];
    private gestureTarget?: Node;
    private viewNode?: Node;
    private worldCamera?: Camera;
    private nativeTouchInput = false;

    private readonly touchStart = (event: EventTouch): void => {
        if (this.beginSwipe(this.pointer(event), true)) event.propagationStopped = true;
    };

    private readonly touchMove = (event: EventTouch): void => {
        if (!this.swipeStart) return;
        this.swipeEnd = this.pointer(event).clone();
        event.propagationStopped = true;
    };

    private readonly touchEnd = (event: EventTouch): void => {
        this.endSwipe(this.pointer(event));
        event.propagationStopped = true;
    };

    private readonly globalTouchStart = (event: EventTouch): void => {
        const location = this.pointer(event);
        const inside = this.isInsideGestureArea(location);
        console.info(
            `[BattleCarousel] touch-start x=${location.x.toFixed(1)} ` +
            `y=${location.y.toFixed(1)} active=${this.node.activeInHierarchy} ` +
            `cards=${this.selectedCards.length} inside=${inside}`,
        );
        if (!this.node.activeInHierarchy ||
            this.selectedCards.length < 2 ||
            !inside) return;
        this.beginSwipe(location);
    };

    private readonly globalTouchMove = (event: EventTouch): void => {
        if (!this.swipeStart) return;
        this.swipeEnd = this.pointer(event).clone();
    };

    private readonly globalTouchEnd = (event: EventTouch): void => {
        this.endSwipe(this.pointer(event));
    };

    private readonly nativeTouchStart = (event: NativeTouchEvent): void => {
        const touch = event.touches?.[0] ?? event.changedTouches?.[0];
        if (!touch) return;
        const location = this.nativePointer(touch);
        if (!this.acceptsGlobalPointer(location)) return;
        this.beginSwipe(location);
    };

    private readonly nativeTouchMove = (event: NativeTouchEvent): void => {
        if (!this.swipeStart) return;
        const touch = event.touches?.[0] ?? event.changedTouches?.[0];
        if (touch) this.swipeEnd = this.nativePointer(touch);
    };

    private readonly nativeTouchEnd = (event: NativeTouchEvent): void => {
        const touch = event.changedTouches?.[0] ?? event.touches?.[0];
        const location = touch ? this.nativePointer(touch) : this.swipeEnd;
        if (location) this.endSwipe(location);
    };

    private readonly mouseDown = (event: EventMouse): void => {
        const location = this.pointer(event);
        if (!this.acceptsGlobalPointer(location)) return;
        this.beginSwipe(location);
    };

    private readonly mouseMove = (event: EventMouse): void => {
        if (!this.swipeStart) return;
        const location = this.pointer(event);
        this.swipeEnd = location.clone();
        if (!this.isInsideGestureArea(location, 48)) this.endSwipe(location);
    };

    private readonly mouseUp = (event: EventMouse): void => {
        this.endSwipe(this.pointer(event));
    };

    initialize(
        heroBasePrefab: Prefab,
        icons: Partial<Record<HeroId, SpriteFrame>>,
        onChange: (index: number) => void,
    ): void {
        this.dispose();
        this.heroBasePrefab = heroBasePrefab;
        this.heroIcons = icons;
        this.onSelectedCardChange = onChange;

        const scrollNode = this.node.getChildByPath('ScrollView');
        const scroll = scrollNode?.getComponent(ScrollView);
        const viewNode = this.node.getChildByPath('ScrollView/view');
        if (!scrollNode || !scroll || !viewNode) {
            throw new Error('BlueSlingshotEx/OperatingArea requires ScrollView/view');
        }

        // The authored ScrollView supplies the masked viewport. Its bounded dragging
        // is disabled because the selected-hero list cycles in both directions.
        scroll.enabled = false;
        this.gestureTarget = scrollNode;
        this.viewNode = viewNode;
        this.worldCamera = this.findWorldCamera();
        this.bindGestures(viewNode, scrollNode);
        this.node.active = false;
    }

    setSelectedCards(cards: readonly HeroId[], activeIndex: number, show: boolean): void {
        this.selectedCards = [...cards];
        this.selectedCardIndex = cards.length
            ? Math.max(0, Math.min(cards.length - 1, Math.floor(activeIndex)))
            : 0;

        const visible = show && cards.length >= 2 && !!this.heroBasePrefab;
        this.node.active = visible;
        if (!visible) return;

        this.node.setPosition(
            cards.length === 2 ? TWO_CARD_POSITION_X : THREE_OR_MORE_CARD_POSITION_X,
            this.node.position.y,
            this.node.position.z,
        );

        const scroll = this.node.getChildByPath('ScrollView')?.getComponent(ScrollView);
        const content = scroll?.content;
        const view = this.viewNode?.getComponent(UITransform);
        if (!scroll || !content || !view) {
            throw new Error('BlueSlingshotEx/OperatingArea requires ScrollView/view/content');
        }

        for (const child of [...content.children]) {
            child.removeFromParent();
            child.destroy();
        }

        const ordered: number[] = [];
        for (let offset = 1; offset < cards.length; offset++) {
            ordered.push((this.selectedCardIndex + offset) % cards.length);
        }
        const width = Math.max(CAROUSEL_MIN_WIDTH, ordered.length * CAROUSEL_ITEM_WIDTH);
        const contentTransform = content.getComponent(UITransform)!;
        Tween.stopAllByTarget(content);
        contentTransform.setAnchorPoint(new Vec2(.5, .5));
        contentTransform.setContentSize(width, view.height);

        const slideDirection = this.slideDirection;
        this.slideDirection = 0;
        content.setPosition(
            CAROUSEL_CONTENT_OFFSET_X + slideDirection * CAROUSEL_SLIDE_DISTANCE,
            0,
            0,
        );

        ordered.forEach((cardIndex, displayIndex) => {
            const node = instantiate(this.heroBasePrefab!);
            node.active = true;
            node.name = `HeroBase_${cardIndex + 1}`;
            node.setPosition(
                -width / 2 + CAROUSEL_ITEM_WIDTH * (displayIndex + .5),
                0,
            );
            this.applyLayer(node, content.layer);
            this.renderHeroBaseIcon(node, cards[cardIndex]);
            content.addChild(node);
        });

        if (slideDirection) {
            tween(content)
                .to(
                    .16,
                    { position: new Vec3(CAROUSEL_CONTENT_OFFSET_X, 0, 0) },
                    { easing: 'quadOut' },
                )
                .start();
        }
    }

    dispose(): void {
        this.unbindGestures();
        this.heroBasePrefab = undefined;
        this.heroIcons = {};
        this.selectedCards = [];
        this.selectedCardIndex = 0;
        this.onSelectedCardChange = undefined;
    }

    onDestroy(): void {
        this.dispose();
    }

    private handleSwipe(start: Vec2 | undefined, end: Vec2): void {
        if (!start || this.selectedCards.length < 2) return;
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        if (Math.abs(dx) < SWIPE_THRESHOLD || Math.abs(dx) <= Math.abs(dy) * 1.15) return;

        const direction = dx < 0 ? 1 : -1;
        const next = (this.selectedCardIndex + direction + this.selectedCards.length) %
            this.selectedCards.length;
        this.slideDirection = direction * -1;
        console.info(`[BattleCarousel] selected ${next + 1}/${this.selectedCards.length}`);
        this.onSelectedCardChange?.(next);
    }

    private beginSwipe(location: Vec2, trustedTarget = false): boolean {
        if (!this.node.activeInHierarchy || this.selectedCards.length < 2) return false;
        if (this.swipeStart) return true;
        if (!trustedTarget && !this.isInsideGestureArea(location)) return false;
        this.swipeStart = location.clone();
        this.swipeEnd = undefined;
        return true;
    }

    private endSwipe(location: Vec2): void {
        const start = this.swipeStart;
        const trackedEnd = this.swipeEnd;
        this.swipeStart = undefined;
        this.swipeEnd = undefined;
        if (start && trackedEnd &&
            Math.abs(trackedEnd.x - start.x) > Math.abs(location.x - start.x)) {
            location = trackedEnd;
        }
        this.handleSwipe(start, location);
    }

    private pointer(event: EventTouch | EventMouse): Vec2 {
        return event.getLocation();
    }

    private nativePointer(touch: NativeTouchPoint): Vec2 {
        const api = (globalThis as {
            tt?: {
                getWindowInfo?: () => { windowWidth?: number; windowHeight?: number };
                getSystemInfoSync?: () => {
                    windowWidth?: number;
                    windowHeight?: number;
                    screenWidth?: number;
                    screenHeight?: number;
                };
            };
        }).tt;
        const info = api?.getWindowInfo?.() ?? api?.getSystemInfoSync?.() ?? {};
        const windowWidth = Number(info.windowWidth) || Number(
            (info as { screenWidth?: number }).screenWidth,
        ) || 1;
        const windowHeight = Number(info.windowHeight) || Number(
            (info as { screenHeight?: number }).screenHeight,
        ) || 1;
        const screenSize = screen.windowSize;
        return new Vec2(
            (Number(touch.clientX) || 0) / windowWidth * screenSize.width,
            screenSize.height - (Number(touch.clientY) || 0) / windowHeight * screenSize.height,
        );
    }

    private acceptsGlobalPointer(location: Vec2): boolean {
        return this.node.activeInHierarchy &&
            this.selectedCards.length >= 2 &&
            this.isInsideGestureArea(location);
    }

    private isInsideGestureArea(location: Vec2, padding = GESTURE_HIT_PADDING): boolean {
        const transform = this.gestureTarget?.getComponent(UITransform);
        if (!transform) return false;
        if (transform.hitTest(location)) return true;

        const camera = this.worldCamera;
        if (!camera) return false;
        const box = transform.getBoundingBoxToWorld();
        const points = [
            camera.worldToScreen(new Vec3(box.xMin, box.yMin, 0)),
            camera.worldToScreen(new Vec3(box.xMin, box.yMax, 0)),
            camera.worldToScreen(new Vec3(box.xMax, box.yMin, 0)),
            camera.worldToScreen(new Vec3(box.xMax, box.yMax, 0)),
        ];
        const minX = Math.min(...points.map(point => point.x)) - padding;
        const maxX = Math.max(...points.map(point => point.x)) + padding;
        const minY = Math.min(...points.map(point => point.y)) - padding;
        const maxY = Math.max(...points.map(point => point.y)) + padding;
        return location.x >= minX && location.x <= maxX &&
            location.y >= minY && location.y <= maxY;
    }

    private bindGestures(viewNode: Node, scrollNode: Node): void {
        this.gestureNodes = [this.node, scrollNode, viewNode];
        for (const node of this.gestureNodes) {
            node.on(Node.EventType.TOUCH_START, this.touchStart, this);
            node.on(Node.EventType.TOUCH_MOVE, this.touchMove, this);
            node.on(Node.EventType.TOUCH_END, this.touchEnd, this);
            node.on(Node.EventType.TOUCH_CANCEL, this.touchEnd, this);
        }
        const tt = (globalThis as {
            tt?: {
                onTouchStart?: (callback: (event: NativeTouchEvent) => void) => void;
                onTouchMove?: (callback: (event: NativeTouchEvent) => void) => void;
                onTouchEnd?: (callback: (event: NativeTouchEvent) => void) => void;
                onTouchCancel?: (callback: (event: NativeTouchEvent) => void) => void;
                offTouchStart?: (callback: (event: NativeTouchEvent) => void) => void;
                offTouchMove?: (callback: (event: NativeTouchEvent) => void) => void;
                offTouchEnd?: (callback: (event: NativeTouchEvent) => void) => void;
                offTouchCancel?: (callback: (event: NativeTouchEvent) => void) => void;
            };
        }).tt;
        if (tt?.onTouchStart && tt.onTouchMove && tt.onTouchEnd) {
            tt.onTouchStart(this.nativeTouchStart);
            tt.onTouchMove(this.nativeTouchMove);
            tt.onTouchEnd(this.nativeTouchEnd);
            tt.onTouchCancel?.(this.nativeTouchEnd);
            this.nativeTouchInput = true;
        } else {
            input.on(Input.EventType.TOUCH_START, this.globalTouchStart, this);
            input.on(Input.EventType.TOUCH_MOVE, this.globalTouchMove, this);
            input.on(Input.EventType.TOUCH_END, this.globalTouchEnd, this);
            input.on(Input.EventType.TOUCH_CANCEL, this.globalTouchEnd, this);
        }
        input.on(Input.EventType.MOUSE_DOWN, this.mouseDown, this);
        input.on(Input.EventType.MOUSE_MOVE, this.mouseMove, this);
        input.on(Input.EventType.MOUSE_UP, this.mouseUp, this);
    }

    private unbindGestures(): void {
        for (const node of this.gestureNodes) {
            if (!node.isValid) continue;
            node.off(Node.EventType.TOUCH_START, this.touchStart, this);
            node.off(Node.EventType.TOUCH_MOVE, this.touchMove, this);
            node.off(Node.EventType.TOUCH_END, this.touchEnd, this);
            node.off(Node.EventType.TOUCH_CANCEL, this.touchEnd, this);
        }
        if (this.nativeTouchInput) {
            const tt = (globalThis as {
                tt?: {
                    offTouchStart?: (callback: (event: NativeTouchEvent) => void) => void;
                    offTouchMove?: (callback: (event: NativeTouchEvent) => void) => void;
                    offTouchEnd?: (callback: (event: NativeTouchEvent) => void) => void;
                    offTouchCancel?: (callback: (event: NativeTouchEvent) => void) => void;
                };
            }).tt;
            tt?.offTouchStart?.(this.nativeTouchStart);
            tt?.offTouchMove?.(this.nativeTouchMove);
            tt?.offTouchEnd?.(this.nativeTouchEnd);
            tt?.offTouchCancel?.(this.nativeTouchEnd);
            this.nativeTouchInput = false;
        } else {
            input.off(Input.EventType.TOUCH_START, this.globalTouchStart, this);
            input.off(Input.EventType.TOUCH_MOVE, this.globalTouchMove, this);
            input.off(Input.EventType.TOUCH_END, this.globalTouchEnd, this);
            input.off(Input.EventType.TOUCH_CANCEL, this.globalTouchEnd, this);
        }
        input.off(Input.EventType.MOUSE_DOWN, this.mouseDown, this);
        input.off(Input.EventType.MOUSE_MOVE, this.mouseMove, this);
        input.off(Input.EventType.MOUSE_UP, this.mouseUp, this);
        this.gestureNodes = [];
        this.gestureTarget = undefined;
        this.viewNode = undefined;
        this.worldCamera = undefined;
        this.swipeStart = undefined;
        this.swipeEnd = undefined;
        this.slideDirection = 0;
    }

    private findWorldCamera(): Camera | undefined {
        for (let current: Node | null = this.node; current; current = current.parent) {
            const camera = current.getChildByName('WorldCamera')?.getComponent(Camera);
            if (camera) return camera;
        }
        return undefined;
    }

    private renderHeroBaseIcon(node: Node, hero: HeroId): void {
        const icon = node.getChildByName('icon_7')?.getComponent(Sprite);
        if (icon) icon.enabled = true;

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
