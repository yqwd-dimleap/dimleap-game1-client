import { _decorator, Component, Graphics, Color, Label, Node, ProgressBar, UIOpacity, UITransform, isValid } from 'cc';
import { TEAM_COLORS } from '../../../ui/theme/BattleTheme';
import { UnitState } from '../../../model/battle/CombatModel';
import { attackTiming, CIKE_TIMING, rangedAttack } from '../../../model/battle/CombatTiming';
import { HEROES } from '../../../model/config/PrototypeConfig';
import { heroStatsWithZoneBonus } from '../../../model/hero/HeroProgress';
import { TroopAssets } from './TroopAssets';
import { TroopSpineView } from './TroopSpineView';
import { reorderUnitNodes } from './UnitDepthOrder';
import { BATTLE_FEEDBACK } from './BattleFeedbackSettings';
const { ccclass } = _decorator;

const DEFAULT_HEALTH_Y = 55;
export const MINE_HEALTH_GAP = 15;
export const MINE_FUSE_LABEL_OFFSET = 20;

interface DamagePopup { node: Node; opacity: UIOpacity; age: number }

@ccclass('UnitView')
export class UnitView extends Component {
    private lastHp = -1;
    private attackSerial = -1;
    private visual!: TroopSpineView;
    private unitId = 0;
    private attackDuration?: number;
    private sample?: { x: number; time: number };
    private deathStarted?: number;
    private deathDuration = 0;
    private damageRoot?: Node;
    private damagePopups: DamagePopup[] = [];
    private fuseLabel?: Label;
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
        const stats = heroStatsWithZoneBonus(unit.hero, unit.level ?? 1, unit.zoneBonus ?? 0);
        this.attackDuration = attackTiming(unit.hero, stats.attackTier, stats.attackRate, stats.attackWait).duration;
        this.lastHp = -1; this.attackSerial = -1; this.details = privateDetails;
        this.sample = undefined;
        this.deathStarted = undefined; this.deathDuration = 0;
        this.clearDamagePopups();
        const ring = this.node.getChildByName('TeamRing');
        const healthNode = this.node.getChildByName('Health');
        if (ring) ring.active = privateDetails;
        if (healthNode) healthNode.active = privateDetails && BATTLE_FEEDBACK.healthBars;
        this.visual = this.node.getChildByName('SpineVisual')!.getComponent(TroopSpineView)!;
        this.visual.configure(unit.hero, assets, unit.action === 'idle' ? 'idle' : 'walk',
            unit.facingX ?? 1, cached, batch, true);
        this.visual.setTeam(unit.team, assets);
        const g = privateDetails ? this.node.getChildByName('TeamRing')!.getComponent(Graphics)! : null;
        if (g) {
        g.clear(); g.fillColor = new Color(0, 0, 0, 65); g.ellipse(0, -12, 18, 7); g.fill();
        g.strokeColor = new Color().fromHEX(TEAM_COLORS[unit.team]); g.lineWidth = 2; g.ellipse(0, -12, 18, 7); g.stroke();
        }
        this.sync(unit, 1, 0);
    }
    sync(unit: UnitState, speed = 1, elapsed = 0): void {
        const previousHp = this.lastHp;
        const mineBlink = unit.hero === 'dilei' && (unit.mineBlinkRemaining ?? 0) > 0;
        if (unit.hp <= 0 && !mineBlink) {
            this.lastHp = unit.hp;
            this.clearDamagePopups();
            if (this.deathStarted === undefined) {
                this.deathStarted = elapsed; this.node.setPosition(unit.x, unit.y);
                this.deathDuration = this.visual.playDeath();
                for (const name of ['TeamRing', 'Health']) {
                    const detail = this.node.getChildByName(name); if (detail) detail.active = false;
                }
                this.hideMineFuse();
            }
            this.visual.setPlaybackScale(speed);
            this.node.active = elapsed - this.deathStarted + 1e-8 < this.deathDuration;
            return;
        }
        this.node.active = true;
        this.node.setPosition(unit.x, unit.y); this.visual.setPlaybackScale(speed);
        const healthNode = this.node.getChildByName('Health');
        if (healthNode) healthNode.active = this.details && BATTLE_FEEDBACK.healthBars && unit.hp > 0;
        if (unit.hp <= 0) {
            const ring = this.node.getChildByName('TeamRing');
            if (ring) ring.active = false;
        }
        const healthY = this.syncHealthHeight(unit, healthNode);
        this.syncMineFuse(unit, healthY);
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
        if (attack) this.visual.play('attack', duration, serial !== this.attackSerial);
        else if (walking) this.visual.play('walk', unit.hero === 'cike' ? CIKE_TIMING.walk : undefined);
        else if (born) this.visual.play('born', CIKE_TIMING.born);
        else if (rangedAttack(unit.hero) || unit.hero === 'cike' || unit.hero === 'dilei') this.visual.play('idle');
        else this.visual.wait();
        this.visual.setMineBlink(unit.hero === 'dilei' ? unit.mineBlinkRemaining : undefined);
        this.attackSerial = serial;
        if (!this.details || unit.hp === previousHp) return;
        const health = healthNode!.getComponent(ProgressBar)!;
        health.progress = unit.hp / unit.maxHp;
        if (health.barSprite) health.barSprite.color = new Color().fromHEX(TEAM_COLORS[unit.team]);
    }
    update(dt: number): void {
        for (let index = this.damagePopups.length - 1; index >= 0; index--) {
            const popup = this.damagePopups[index];
            popup.age += dt;
            const progress = Math.min(1, popup.age / .7);
            if (progress >= 1 || !isValid(popup.node, true)) {
                if (isValid(popup.node, true)) popup.node.destroy();
                this.damagePopups.splice(index, 1);
                continue;
            }
            popup.node.setPosition(0, 68 + 34 * progress, 0);
            popup.opacity.opacity = Math.round(255 * (1 - progress));
        }
    }
    private spawnDamageValue(damage: number): void {
        if (!(damage > 0)) return;
        if (!this.damageRoot) {
            this.damageRoot = new Node('DamageValues');
            this.damageRoot.layer = this.node.layer;
            this.node.addChild(this.damageRoot);
        }
        const node = new Node('DamageValue');
        node.layer = this.node.layer;
        this.damageRoot.addChild(node);
        node.setPosition(0, 68, 0);
        node.addComponent(UITransform).setContentSize(140, 42);
        const label = node.addComponent(Label);
        label.string = `-${Math.max(1, Math.round(damage))}`;
        label.fontSize = 24;
        label.lineHeight = 30;
        label.isBold = true;
        label.color = new Color(255, 224, 72, 255);
        label.enableOutline = true;
        label.outlineColor = new Color(92, 28, 15, 255);
        label.outlineWidth = 2;
        const opacity = node.addComponent(UIOpacity);
        this.damagePopups.push({ node, opacity, age: 0 });
    }
    private clearDamagePopups(): void {
        for (const popup of this.damagePopups) if (isValid(popup.node, true)) popup.node.destroy();
        this.damagePopups.length = 0;
    }
    private syncHealthHeight(unit: UnitState, healthNode: Node | null): number {
        const y = unit.hero === 'dilei' ? this.visual.setupTopY() + MINE_HEALTH_GAP : DEFAULT_HEALTH_Y;
        if (healthNode && healthNode.position.y !== y) healthNode.setPosition(0, y, 0);
        return y;
    }
    private syncMineFuse(unit: UnitState, healthY: number): void {
        const remaining = unit.hero === 'dilei' && this.details && BATTLE_FEEDBACK.healthBars && unit.hp > 0
            ? unit.mineFuseRemaining : undefined;
        if (remaining === undefined || remaining <= 0) {
            this.hideMineFuse();
            return;
        }
        if (!this.fuseLabel || !isValid(this.fuseLabel.node, true)) {
            const node = new Node('MineFuseLabel');
            node.layer = this.node.layer;
            this.node.addChild(node);
            node.setPosition(0, healthY + MINE_FUSE_LABEL_OFFSET, 0);
            node.addComponent(UITransform).setContentSize(64, 26);
            const label = node.addComponent(Label);
            label.fontSize = 20;
            label.lineHeight = 24;
            label.isBold = true;
            label.color = new Color(255, 224, 72, 255);
            label.enableOutline = true;
            label.outlineColor = new Color(92, 28, 15, 255);
            label.outlineWidth = 2;
            this.fuseLabel = label;
        }
        this.fuseLabel.node.setPosition(0, healthY + MINE_FUSE_LABEL_OFFSET, 0);
        this.fuseLabel.node.active = true;
        this.fuseLabel.string = `${Math.max(1, Math.ceil(remaining - 1e-8))}s`;
    }
    private hideMineFuse(): void {
        if (this.fuseLabel && isValid(this.fuseLabel.node, true)) this.fuseLabel.node.active = false;
    }
    private details = true;
}
