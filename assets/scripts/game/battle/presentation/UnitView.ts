import { _decorator, Component, Graphics, Color, Label, Node, ProgressBar, UIOpacity, UITransform, isValid } from 'cc';
import { TEAM_COLORS } from '../../../ui/theme/BattleTheme';
import { UnitState } from '../../../model/battle/CombatModel';
import { attackTiming, CIKE_TIMING, rangedAttack } from '../../../model/battle/CombatTiming';
import { HEROES, HeroId } from '../../../model/config/PrototypeConfig';
import { heroStatsWithZoneBonus } from '../../../model/hero/HeroProgress';
import { TroopAssets } from './TroopAssets';
import { TroopSpineView } from './TroopSpineView';
import { reorderUnitNodes } from './UnitDepthOrder';
import { BATTLE_FEEDBACK } from './BattleFeedbackSettings';
const { ccclass } = _decorator;

const DEFAULT_HEALTH_Y = 55;
export const MINE_HEALTH_GAP = 15;
const DAMAGE_POPUP_POOL_LIMIT = 6;
const TEAM_RING_FILL = new Color(0, 0, 0, 65);
const TEAM_COLORS_RGB = TEAM_COLORS.map(color => new Color().fromHEX(color));

interface DamagePopup { node: Node; label: Label; opacity: UIOpacity; age: number }

@ccclass('UnitView')
export class UnitView extends Component {
    private lastHp = -1;
    private attackSerial = -1;
    private visual!: TroopSpineView;
    private unitId = 0;
    private configuredHero: HeroId = 'shield';
    private attackDuration?: number;
    private sample?: { x: number; time: number };
    private deathStarted?: number;
    private deathDuration = 0;
    private deathFinished = false;
    private damageRoot?: Node;
    private damagePopups: DamagePopup[] = [];
    private damagePool: DamagePopup[] = [];
    private ring: Node | null = null;
    private healthNode: Node | null = null;
    private healthBar: ProgressBar | null = null;
    private teamColor = new Color();
    get heroId(): HeroId { return this.configuredHero; }
    static sortByDepth(views: Iterable<UnitView>, bulk = false, target: UnitView[] = []): void {
        // Unit roots are ground positions: draw higher Y first, then the foreground at lower Y.
        target.length = 0;
        for (const view of views) target.push(view);
        const sorted = target.sort((a, b) => b.node.position.y - a.node.position.y || a.unitId - b.unitId);
        if (bulk && reorderUnitNodes(sorted.map(view => view.node))) return;
        sorted.forEach((view, index) => { if (view.node.getSiblingIndex() !== index) view.node.setSiblingIndex(index); });
    }
    configure(unit: UnitState, assets: TroopAssets, cached = false, batch = true, privateDetails = true): void {
        this.unitId = unit.id;
        this.configuredHero = unit.hero;
        const stats = heroStatsWithZoneBonus(unit.hero, unit.level ?? 1, unit.zoneBonus ?? 0);
        this.attackDuration = attackTiming(unit.hero, stats.attackTier, stats.attackRate, stats.attackWait).duration;
        this.lastHp = -1; this.attackSerial = -1; this.details = privateDetails;
        this.sample = undefined;
        this.deathStarted = undefined; this.deathDuration = 0;
        this.deathFinished = false;
        this.clearDamagePopups();
        this.ring = this.node.getChildByName('TeamRing');
        this.healthNode = this.node.getChildByName('Health');
        this.healthBar = this.healthNode?.getComponent(ProgressBar) ?? null;
        if (this.ring) this.ring.active = privateDetails;
        if (this.healthNode) this.healthNode.active = privateDetails && BATTLE_FEEDBACK.healthBars;
        this.visual = this.node.getChildByName('SpineVisual')!.getComponent(TroopSpineView)!;
        this.visual.configure(unit.hero, assets, unit.hero === 'dilei' || unit.action === 'idle' ? 'idle' : 'walk',
            unit.facingX ?? 1, cached, batch, true);
        this.visual.setTeam(unit.team, assets);
        this.teamColor = TEAM_COLORS_RGB[unit.team];
        const g = privateDetails ? this.ring?.getComponent(Graphics) : null;
        if (g) {
        g.clear(); g.fillColor = TEAM_RING_FILL; g.ellipse(0, -12, 18, 7); g.fill();
        g.strokeColor = this.teamColor; g.lineWidth = 2; g.ellipse(0, -12, 18, 7); g.stroke();
        }
        this.sync(unit, 1, 0);
    }
    sync(unit: UnitState, speed = 1, elapsed = 0): void {
        if (this.deathFinished) return;
        const previousHp = this.lastHp;
        const mineBlink = unit.hero === 'dilei' && (unit.mineBlinkRemaining ?? 0) > 0;
        if (unit.hp <= 0 && !mineBlink) {
            this.lastHp = unit.hp;
            this.clearDamagePopups();
            if (this.deathStarted === undefined) {
                this.deathStarted = elapsed; this.node.setPosition(unit.x, unit.y);
                this.deathDuration = this.visual.playDeath();
                if (this.ring) this.ring.active = false;
                if (this.healthNode) this.healthNode.active = false;
            }
            if (elapsed - this.deathStarted + 1e-8 >= this.deathDuration) {
                this.deathFinished = true;
                this.node.active = false;
                return;
            }
            this.visual.setPlaybackScale(speed);
            this.node.active = true;
            return;
        }
        this.node.active = true;
        this.node.setPosition(unit.x, unit.y); this.visual.setPlaybackScale(speed);
        if (this.healthNode) this.healthNode.active = this.details && BATTLE_FEEDBACK.healthBars && unit.hp > 0;
        if (unit.hp <= 0) {
            if (this.ring) this.ring.active = false;
        }
        this.syncHealthHeight(unit, this.healthNode);
        if (!BATTLE_FEEDBACK.damageValues) this.clearDamagePopups();
        if (previousHp >= 0 && unit.hp < previousHp) {
            this.visual.playHit();
            if (this.details && BATTLE_FEEDBACK.damageValues)
                this.spawnDamageValue(previousHp - unit.hp);
        }
        this.lastHp = unit.hp;
        const attack = unit.action === 'attack', serial = unit.attackSerial ?? 0;
        // Lock the direction for the entire swing; a new attack can choose a different side.
        const walking = unit.action === 'walk', born = unit.action === 'born';
        if (attack && serial !== this.attackSerial) this.visual.setFacing(unit.facingX ?? 0);
        else if (unit.hero === 'cike' && (walking || born)) this.visual.setFacing(unit.facingX ?? 0);
        else if (walking) {
            if (!this.sample) this.visual.setFacing(unit.facingX ?? 0);
            else if (elapsed > this.sample.time) this.visual.setMovementFacing(unit.facingX ?? 0,
                unit.x - this.sample.x, elapsed - this.sample.time);
        } else this.visual.setMovementFacing(0, 0, 0);
        if (!this.sample) this.sample = { x: unit.x, time: elapsed };
        else { this.sample.x = unit.x; this.sample.time = elapsed; }
        const config = HEROES[unit.hero];
        const duration = this.attackDuration ??
            attackTiming(unit.hero, config.attackTier, config.attackRate, config.attackWait).duration;
        if (unit.hero === 'dilei') this.visual.play('idle');
        else if (attack) this.visual.play('attack', duration, serial !== this.attackSerial);
        else if (walking) this.visual.play('walk', unit.hero === 'cike' ? CIKE_TIMING.walk : undefined);
        else if (born) this.visual.play('born', CIKE_TIMING.born);
        else if (rangedAttack(unit.hero) || unit.hero === 'cike') this.visual.play('idle');
        else this.visual.wait();
        this.visual.setMineBlink(unit.hero === 'dilei' ? unit.mineBlinkRemaining : undefined);
        this.attackSerial = serial;
        if (!this.details || unit.hp === previousHp) return;
        if (this.healthBar) {
            this.healthBar.progress = unit.hp / unit.maxHp;
            if (this.healthBar.barSprite) this.healthBar.barSprite.color = this.teamColor;
        }
    }
    update(dt: number): void {
        for (let index = this.damagePopups.length - 1; index >= 0; index--) {
            const popup = this.damagePopups[index];
            popup.age += dt;
            const progress = Math.min(1, popup.age / .7);
            if (progress >= 1 || !isValid(popup.node, true)) {
                this.recycleDamagePopup(popup);
                this.damagePopups.splice(index, 1);
                continue;
            }
            popup.node.setPosition(0, 68 + 34 * progress, 0);
            popup.opacity.opacity = Math.round(255 * (1 - progress));
        }
    }
    setPlaybackScale(speed: number): void { this.visual?.setPlaybackScale(speed); }
    private spawnDamageValue(damage: number): void {
        if (!(damage > 0)) return;
        if (!this.damageRoot) {
            this.damageRoot = new Node('DamageValues');
            this.damageRoot.layer = this.node.layer;
            this.node.addChild(this.damageRoot);
        }
        const popup = this.damagePool.pop() ?? this.createDamagePopup();
        popup.age = 0;
        popup.label.string = `-${Math.max(1, Math.round(damage))}`;
        popup.opacity.opacity = 255;
        popup.node.setPosition(0, 68, 0);
        popup.node.active = true;
        this.damagePopups.push(popup);
    }
    private createDamagePopup(): DamagePopup {
        const node = new Node('DamageValue');
        node.layer = this.node.layer;
        this.damageRoot!.addChild(node);
        node.addComponent(UITransform).setContentSize(140, 42);
        const label = node.addComponent(Label);
        label.fontSize = 24;
        label.lineHeight = 30;
        label.isBold = true;
        label.color = new Color(255, 224, 72, 255);
        label.enableOutline = true;
        label.outlineColor = new Color(92, 28, 15, 255);
        label.outlineWidth = 2;
        const opacity = node.addComponent(UIOpacity);
        return { node, label, opacity, age: 0 };
    }
    private recycleDamagePopup(popup: DamagePopup): void {
        if (isValid(popup.node, true)) {
            popup.node.active = false;
            if (this.damagePool.length < DAMAGE_POPUP_POOL_LIMIT) {
                this.damagePool.push(popup);
                return;
            }
            popup.node.destroy();
        }
    }
    private clearDamagePopups(): void {
        for (const popup of this.damagePopups) this.recycleDamagePopup(popup);
        this.damagePopups.length = 0;
    }
    private syncHealthHeight(unit: UnitState, healthNode: Node | null): number {
        const y = unit.hero === 'dilei' ? this.visual.setupTopY() + MINE_HEALTH_GAP : DEFAULT_HEALTH_Y;
        if (healthNode && healthNode.position.y !== y) healthNode.setPosition(0, y, 0);
        return y;
    }
    private details = true;
}
