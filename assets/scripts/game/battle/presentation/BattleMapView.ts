import { _decorator, BoxCollider2D, CircleCollider2D, Collider2D, Color, Component, EffectAsset, ERigidBody2DType, Material, Node, PolygonCollider2D, RigidBody2D, Size, sp, Sprite, UITransform, Vec2, Vec3, Vec4 } from 'cc';
import { RULES, Zone } from '../../../model/config/PrototypeConfig';
import { authoredZoneLayout, randomZoneLayout, zoneOverlapsCircle } from '../../../model/battle/BattleMap';
import type { CombatObstacle, CombatObstacleBox, CombatObstaclePart } from '../../../model/battle/CombatCollision';
import { createObstaclePolygon } from '../../../model/battle/CombatCollision';
import { obstacleCollisionPolygons, obstacleCollisionRects } from '../../../model/battle/ObstacleColliderData';
import { BattleZone } from './BattleZone';
const { ccclass, property } = _decorator;
interface HighlightToken { node: Node; launched: boolean; enteredArena: boolean; moving: boolean }
const SETTLE_HIGHLIGHT_HOLD_SECONDS = .5;
const AIM_OUTLINE_COLOR = new Color(42, 38, 35, 205);
const AIM_BOUNDARY_OUTLINE_PX = 4;
const AIM_OBSTACLE_OUTLINE_PX = 3;

@ccclass('BattleMapView')
export class BattleMapView extends Component {
    @property({ tooltip: '关闭时使用编辑器布局；开启后每局生成不重叠增益布局。' }) randomizeZones = false;
    @property({ tooltip: '0为每局新种子；非0用于复现同一地图。' }) layoutSeed = 0;
    @property({ tooltip: '仅随机布局：增益轮廓距场地边缘的最小距离。固定地图保留编辑器位置。' }) edgeMargin = 48;
    @property({ tooltip: '随机布局中增益块之间的最小间距。' }) zoneGap = 16;
    @property({ tooltip: '障碍物按透明轮廓生成精确碰撞；缺少轮廓数据时回退为完整图片矩形。' })
    fullSpriteObstacleBounds = true;
    mapId = '';
    private zoneRoot?: Node;
    private authored?: Zone[];
    private regions: BattleZone[] = [];
    private solidObstacles: readonly CombatObstacle[] = [];
    private current: readonly Zone[] = [];
    private highlightEffect?: EffectAsset;
    private aimOutlineEffect?: EffectAsset;
    private bufferFlagData?: sp.SkeletonData;
    private aimPreviewActive = false;
    private aimOutlineNodes: Node[] = [];
    private aimOutlineMaterials: Material[] = [];
    private tutorialPulseActive = false;
    private readonly litZones = new Set<string>();
    private readonly releaseDelays = new Map<string, number>();
    seed: number | null = null;
    get obstacles(): readonly CombatObstacle[] { return this.solidObstacles; }
    get highlightedZoneIds(): readonly string[] { return Array.from(this.litZones); }
    get aimPreviewVisible(): boolean { return this.aimPreviewActive; }
    get aimOutlineCount(): number { return this.aimOutlineNodes.length; }

    bind(mapId: string, zoneRoot: Node, highlightEffect?: EffectAsset, aimOutlineEffect?: EffectAsset,
        bufferFlagData?: sp.SkeletonData): void {
        this.clearAimOutlines();
        this.aimPreviewActive = false;
        this.mapId = mapId;
        this.zoneRoot = zoneRoot;
        this.authored = undefined;
        this.regions = [];
        this.current = [];
        this.seed = null;
        this.litZones.clear();
        this.releaseDelays.clear();
        this.highlightEffect = highlightEffect;
        this.aimOutlineEffect = aimOutlineEffect;
        this.bufferFlagData = bufferFlagData;
        this.tutorialPulseActive = false;
    }

    label(id: string, text: string): void {
        const region = this.regions.find(region => region.id === id);
        if (!region) throw new Error(`Unknown battle zone: ${id}`);
        region.renderValue(text);
    }

    layout(board: Node): Zone[] {
        const bounds = RULES;
        this.solidObstacles = this.readObstacles(board);
        if (!this.authored) {
            this.regions = (this.zoneRoot ?? this.node).getComponentsInChildren(BattleZone)
                .filter(region => region.node.activeInHierarchy)
                .sort((a, b) => a.id.localeCompare(b.id));
            if (!this.regions.length) throw new Error(`Battle map has no zones: ${this.mapId || this.node.name}`);
            this.authored = this.regions.map(region => region.read(board));
            if (this.highlightEffect) for (const region of this.regions) region.setHighlightEffect(this.highlightEffect);
            for (const region of this.regions) region.configureBufferAnimation(this.bufferFlagData);
        }
        this.seed = this.randomizeZones ? (this.layoutSeed || (Date.now() ^ Math.floor(Math.random() * 0xffffffff))) >>> 0 : null;
        // Authored art may intentionally extend behind the environment frame.
        // Its visual transform and ownership polygon must remain exactly aligned.
        let zones: Zone[];
        if (this.seed === null) {
            zones = authoredZoneLayout(this.authored);
        } else {
            zones = randomZoneLayout(this.authored, bounds, this.seed, this.edgeMargin, this.zoneGap);
            const origin = board.getComponent(UITransform)!;
            for (const zone of zones) {
                const region = this.regions.find(r => r.id === zone.id)!;
                const parent = region.node.parent!.getComponent(UITransform)!;
                const position = parent.convertToNodeSpaceAR(origin.convertToWorldSpaceAR(new Vec3(zone.x, zone.y)));
                region.node.setPosition(position);
            }
        }
        this.current = zones;
        return zones;
    }

    /** Called after token motion so highlights follow the same token-radius overlap used by settlement. */
    updateHighlights(tokens: readonly HighlightToken[], dt: number): readonly string[] {
        const previous = new Set(this.litZones);
        this.litZones.clear();
        const movingCentres = tokens
            .filter(token => token.launched && token.moving && token.node.isValid)
            .map(token => token.node.position);
        const stoppedCentres = tokens
            .filter(token => token.launched && !token.moving && token.node.isValid)
            .map(token => token.node.position);
        const step = Math.max(0, Math.min(dt, .1));
        for (const zone of this.current) {
            const movingInside = movingCentres.some(point =>
                zoneOverlapsCircle(point, RULES.tokenRadius, zone, RULES.zoneContactDepth));
            const stoppedInside = stoppedCentres.some(point =>
                zoneOverlapsCircle(point, RULES.tokenRadius, zone, RULES.zoneContactDepth));
            let active = movingInside || this.tutorialPulseActive;
            if (movingInside) {
                this.releaseDelays.delete(zone.id);
            } else if (stoppedInside && (previous.has(zone.id) || this.releaseDelays.has(zone.id))) {
                // Keep the completed pass visible for half a second after the base settles.
                const remaining = this.releaseDelays.get(zone.id) ?? SETTLE_HIGHLIGHT_HOLD_SECONDS;
                if (remaining > 0) {
                    active = true;
                    this.releaseDelays.set(zone.id, remaining - step);
                } else {
                    this.releaseDelays.delete(zone.id);
                }
            } else {
                this.releaseDelays.delete(zone.id);
            }
            const region = this.regions.find(candidate => candidate.id === zone.id);
            if (!region) continue;
            region.trackHighlight(active, dt);
            if (active) this.litZones.add(zone.id);
        }
        return this.highlightedZoneIds;
    }

    setTutorialPulse(active: boolean): void {
        this.tutorialPulseActive = active;
        for (const region of this.regions) {
            region.setTutorialPulse(active);
            if (active) this.litZones.add(region.id);
        }
    }

    /** Shows collision silhouettes and fills every buffer zone while the player is stretching. */
    setAimPreview(active: boolean): void {
        if (this.aimPreviewActive === active) return;
        this.aimPreviewActive = active;
        for (const region of this.regions) region.setAimPreview(active);
        if (active) this.createAimOutlines();
        else this.clearAimOutlines();
    }

    clearHighlights(): void {
        this.setAimPreview(false);
        this.litZones.clear();
        this.releaseDelays.clear();
        for (const region of this.regions) region.clearHighlight();
    }

    private createAimOutlines(): void {
        if (!this.aimOutlineEffect || this.aimOutlineNodes.length) return;
        const root = this.zoneRoot?.parent ?? this.node;
        const internal = root.getChildByName('internal_bg');
        if (internal) this.addAimOutline(internal, root, AIM_BOUNDARY_OUTLINE_PX);

        const obstacleRoot = root.getChildByName('ObstacleLayer');
        if (!obstacleRoot) return;
        const sprites: Sprite[] = [];
        const collect = (node: Node): void => {
            for (const child of node.children) {
                if (!child.activeInHierarchy) continue;
                const sprite = child.getComponent(Sprite);
                if (sprite?.spriteFrame) sprites.push(sprite);
                collect(child);
            }
        };
        collect(obstacleRoot);
        for (const sprite of sprites) this.addAimOutline(sprite.node, sprite.node, AIM_OBSTACLE_OUTLINE_PX);
    }

    private addAimOutline(sourceNode: Node, parent: Node, widthPx: number): void {
        const source = sourceNode.getComponent(Sprite), sourceUI = sourceNode.getComponent(UITransform);
        if (!source?.spriteFrame || !sourceUI || !this.aimOutlineEffect) return;
        const node = new Node(`${sourceNode.name}_AimOutline`);
        node.layer = sourceNode.layer;
        parent.addChild(node);
        if (parent !== sourceNode) {
            node.setPosition(sourceNode.position);
            node.setRotation(sourceNode.rotation);
            node.setScale(sourceNode.scale);
        }
        const ui = node.addComponent(UITransform);
        const sprite = node.addComponent(Sprite);
        sprite.spriteFrame = source.spriteFrame;
        sprite.type = source.type;
        sprite.sizeMode = source.sizeMode;
        sprite.trim = source.trim;
        ui.setContentSize(sourceUI.width, sourceUI.height);
        ui.setAnchorPoint(sourceUI.anchorX, sourceUI.anchorY);

        const material = new Material();
        material.initialize({ effectAsset: this.aimOutlineEffect });
        const texture = source.spriteFrame.texture;
        const textureWidth = Math.max(1, texture?.width ?? sourceUI.width);
        const textureHeight = Math.max(1, texture?.height ?? sourceUI.height);
        material.setProperty('outlineColor', AIM_OUTLINE_COLOR);
        material.setProperty('outlineParams',
            new Vec4(widthPx / textureWidth, widthPx / textureHeight, 0, 0));
        sprite.customMaterial = material;
        this.aimOutlineNodes.push(node);
        this.aimOutlineMaterials.push(material);
    }

    private clearAimOutlines(): void {
        for (const node of this.aimOutlineNodes) {
            if (node.isValid) node.destroy();
        }
        this.aimOutlineNodes.length = 0;
        for (const material of this.aimOutlineMaterials) material.destroy();
        this.aimOutlineMaterials.length = 0;
    }

    onDestroy(): void {
        this.clearAimOutlines();
    }

    private readObstacles(board: Node): CombatObstacle[] {
        const root = this.zoneRoot?.parent ?? this.node;
        const obstacleRoot = root.getChildByName('ObstacleLayer');
        // An empty or absent obstacle layer means this map has no solid props.
        // Falling back to the map root would turn every authored zone sprite into a collider.
        if (!obstacleRoot) return [];
        const boardTransform = board.getComponent(UITransform);
        if (!boardTransform) throw new Error('BattleMap obstacle extraction requires a board UITransform');
        const obstacles: CombatObstacle[] = [];
        const colliders: Collider2D[] = [];
        const visit = (node: Node): void => {
            for (const child of node.children) {
                if (!child.activeInHierarchy) continue;
                const existing = child.getComponents(Collider2D);
                const ui = child.getComponent(UITransform), sprite = child.getComponent(Sprite);
                const spriteFrame = sprite?.spriteFrame;
                const contourPolygons = spriteFrame ? obstacleCollisionPolygons(spriteFrame.uuid) : undefined;
                const contourRects = !contourPolygons?.length && spriteFrame
                    ? obstacleCollisionRects(spriteFrame.uuid) : undefined;
                if ((contourPolygons?.length || contourRects?.length) && ui && ui.width > 0 && ui.height > 0) {
                    for (const collider of existing) child.removeComponent(collider);
                    if (!child.getComponent(RigidBody2D)) {
                        const body = child.addComponent(RigidBody2D);
                        body.type = ERigidBody2DType.Static;
                    }
                    const toBoard = (x: number, y: number): Vec3 => {
                        const world = Vec3.transformMat4(new Vec3(), new Vec3(x, y, 0), child.worldMatrix);
                        return boardTransform.convertToNodeSpaceAR(world);
                    };
                    const parts: CombatObstaclePart[] = [];
                    if (contourPolygons?.length) {
                        for (const polygon of contourPolygons) {
                            const localPoints: Vec2[] = [];
                            const boardPoints: { x: number; y: number }[] = [];
                            for (const [normalizedX, normalizedY] of polygon) {
                                const localX = (normalizedX - ui.anchorX) * ui.width;
                                const localY = (normalizedY - ui.anchorY) * ui.height;
                                localPoints.push(new Vec2(localX, localY));
                                const boardPoint = toBoard(localX, localY);
                                boardPoints.push({ x: boardPoint.x, y: boardPoint.y });
                            }
                            const collider = child.addComponent(PolygonCollider2D);
                            collider.points = localPoints;
                            collider.offset = new Vec2();
                            collider.group = 2;
                            collider.restitution = RULES.wallRestitution;
                            collider.apply();
                            parts.push(createObstaclePolygon(boardPoints));
                        }
                    } else if (contourRects?.length) {
                        const worldScale = child.worldScale;
                        const flipX = worldScale.x < 0 ? -1 : 1;
                        const flipY = worldScale.y < 0 ? -1 : 1;
                        const origin = toBoard(0, 0);
                        const unitX = toBoard(1, 0), unitY = toBoard(0, 1);
                        unitX.x -= origin.x; unitX.y -= origin.y;
                        unitY.x -= origin.x; unitY.y -= origin.y;
                        const scaleX = Math.hypot(unitX.x, unitX.y), scaleY = Math.hypot(unitY.x, unitY.y);
                        if (!(scaleX > 0) || !(scaleY > 0) || !Number.isFinite(scaleX) || !Number.isFinite(scaleY))
                            throw new Error(`Invalid obstacle transform: ${child.name}`);
                        const angle = Math.atan2(unitX.y, unitX.x);
                        for (const [left, top, right, bottom] of contourRects) {
                            const x0 = (left - ui.anchorX) * ui.width, x1 = (right - ui.anchorX) * ui.width;
                            const y0 = (1 - bottom - ui.anchorY) * ui.height;
                            const y1 = (1 - top - ui.anchorY) * ui.height;
                            const width = x1 - x0, height = y1 - y0;
                            if (!(width > 0) || !(height > 0)) continue;
                            const offsetX = (x0 + x1) * .5, offsetY = (y0 + y1) * .5;
                            const collider = child.addComponent(BoxCollider2D);
                            collider.size = new Size(width, height);
                            // Box2D uses abs(worldScale) for collider offsets, so mirrored
                            // art needs its local offsets flipped explicitly to match.
                            collider.offset = new Vec2(offsetX * flipX, offsetY * flipY);
                            collider.group = 2;
                            collider.restitution = RULES.wallRestitution;
                            collider.apply();
                            const box: CombatObstacleBox = {
                                x: origin.x + offsetX * unitX.x + offsetY * unitY.x,
                                y: origin.y + offsetX * unitX.y + offsetY * unitY.y,
                                halfWidth: width * .5 * scaleX,
                                halfHeight: height * .5 * scaleY,
                                angle,
                            };
                            parts.push(box);
                        }
                    }
                    if (parts.length) {
                        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                        for (const part of parts) {
                            if ('vertices' in part) {
                                minX = Math.min(minX, part.minX); maxX = Math.max(maxX, part.maxX);
                                minY = Math.min(minY, part.minY); maxY = Math.max(maxY, part.maxY);
                            } else {
                                const cos = Math.cos(part.angle), sin = Math.sin(part.angle);
                                const extentX = Math.abs(cos) * part.halfWidth + Math.abs(sin) * part.halfHeight;
                                const extentY = Math.abs(sin) * part.halfWidth + Math.abs(cos) * part.halfHeight;
                                minX = Math.min(minX, part.x - extentX); maxX = Math.max(maxX, part.x + extentX);
                                minY = Math.min(minY, part.y - extentY); maxY = Math.max(maxY, part.y + extentY);
                            }
                        }
                        obstacles.push({
                            id: child.uuid, kind: 'compound',
                            x: (minX + maxX) * .5, y: (minY + maxY) * .5,
                            minX, minY, maxX, maxY, parts,
                        });
                    }
                } else if (this.fullSpriteObstacleBounds && sprite && ui && ui.width > 0 && ui.height > 0) {
                    // Treat each obstacle image as one solid rectangle. This avoids
                    // transparent holes and concave authored colliders trapping troops.
                    for (const collider of existing) child.removeComponent(collider);
                    const collider = child.addComponent(BoxCollider2D);
                    collider.size = new Size(ui.width, ui.height);
                    collider.offset = new Vec2(
                        (.5 - ui.anchorX) * ui.width,
                        (.5 - ui.anchorY) * ui.height,
                    );
                    collider.group = 2;
                    collider.restitution = RULES.wallRestitution;
                    collider.apply();
                    colliders.push(collider);
                } else if (existing.length) {
                    for (const collider of existing) {
                        if (collider.group !== 2) collider.group = 2;
                        collider.apply();
                    }
                    colliders.push(...existing);
                } else {
                    // Several authored maps use obstacle art without physics metadata.
                    // Materialize a static circle from the sprite's final UITransform size
                    // so both guide reflection and token collision share one source of truth.
                    if (sprite && ui && ui.width > 0 && ui.height > 0) {
                        const collider = child.addComponent(CircleCollider2D);
                        collider.radius = Math.min(ui.width, ui.height) * .45;
                        collider.offset = new Vec2();
                        collider.group = 2;
                        collider.apply();
                        colliders.push(collider);
                    }
                }
                visit(child);
            }
        };
        visit(obstacleRoot);
        for (const collider of colliders) {
            if (!collider.enabledInHierarchy) continue;
            const id = `${collider.node.uuid}:${obstacles.length}`;
            const offset = collider.offset;
            const toBoard = (x: number, y: number): Vec3 => {
                const world = Vec3.transformMat4(new Vec3(), new Vec3(x, y, 0), collider.node.worldMatrix);
                return boardTransform.convertToNodeSpaceAR(world);
            };
            const center = toBoard(offset.x, offset.y);
            if (collider instanceof CircleCollider2D) {
                const edge = toBoard(offset.x + collider.radius, offset.y);
                const radius = Math.hypot(edge.x - center.x, edge.y - center.y);
                if (!(radius > 0) || !Number.isFinite(radius))
                    throw new Error(`Invalid circle obstacle: ${collider.node.name}`);
                obstacles.push({ id, kind: 'circle', x: center.x, y: center.y, radius });
                continue;
            }
            if (!(collider instanceof BoxCollider2D)) continue;
            const xEdge = toBoard(offset.x + collider.size.width * .5, offset.y);
            const yEdge = toBoard(offset.x, offset.y + collider.size.height * .5);
            const axisX = { x: xEdge.x - center.x, y: xEdge.y - center.y };
            const axisY = { x: yEdge.x - center.x, y: yEdge.y - center.y };
            const halfWidth = Math.hypot(axisX.x, axisX.y);
            const halfHeight = Math.hypot(axisY.x, axisY.y);
            if (!(halfWidth > 0) || !(halfHeight > 0) || !Number.isFinite(halfWidth) || !Number.isFinite(halfHeight))
                throw new Error(`Invalid box obstacle: ${collider.node.name}`);
            obstacles.push({ id, kind: 'box', x: center.x, y: center.y, halfWidth, halfHeight,
                angle: Math.atan2(axisX.y, axisX.x) });
        }
        return obstacles;
    }
}
