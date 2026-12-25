import { _decorator, Component, Node, UIOpacity, UITransform, isValid, sp } from 'cc';
import { HeroId, Team } from '../../../model/config/PrototypeConfig';
import { rangedAttack } from '../../../model/battle/CombatTiming';
import { TroopAssets } from './TroopAssets';
import { BATTLE_FEEDBACK, DEFAULT_HIT_OPACITY } from './BattleFeedbackSettings';
import { BATTLE_VISUAL_SCALE } from '../../../model/config/BattleVisualScale';
import { GameTables } from '../../../model/config/GameTables';
const { ccclass } = _decorator;

const HIT_FADE_SECONDS = .7;
const MINE_BLINK_MIN_OPACITY = 72;
const MINE_BLINK_TOGGLES_PER_SECOND = 8;

@ccclass('TroopSpineView')
export class TroopSpineView extends Component {
    private skeleton!: sp.Skeleton;
    private attackFx?: sp.Skeleton;
    private opacity?: UIOpacity;
    private hitFade = 0;
    private hitMinOpacity = DEFAULT_HIT_OPACITY;
    private speed = 1;
    private clipScale = 1;
    private current = '';
    private held = false;
    private blinking = false;
    private direction = 1;
    private turnDirection = 0;
    private turnSeconds = 0;
    private turnDistance = 0;
    private hero?: HeroId;
    private team?: Team;
    private requested: 'idle' | 'walk' | 'born' | 'attack' = 'idle';
    private requestedDuration?: number;
    private cached = false;
    private batched = true;
    private displayRole: 'combat' | 'token' = 'combat';
    private arrivalScale = 1;
    private dying = false;
    private assets!: TroopAssets;
    setDisplayRole(role: 'combat' | 'token'): void {
        this.displayRole = role; this.applyDisplayScale();
    }
    applyDisplayScale(): void {
        const scale = this.displayRole === 'token'
            ? BATTLE_VISUAL_SCALE.tokenTroop
            : this.hero && GameTables.ready
                ? GameTables.current.hero(this.hero).hero_scale
                : BATTLE_VISUAL_SCALE.combatTroop;
        this.node.setScale(scale * this.arrivalScale, scale * this.arrivalScale, 1);
    }
    setupTopY(): number {
        const bounds = (this.skeleton?.skeletonData?.skeletonJson as any)?.skeleton;
        if (!bounds || !Number.isFinite(bounds.y) || !Number.isFinite(bounds.height)) return this.node.position.y;
        return this.node.position.y + (bounds.y + bounds.height) * Math.abs(this.node.scale.y);
    }
    setArrivalScale(scale: number): void { this.arrivalScale = scale; this.applyDisplayScale(); }
    onEnable(): void {
        if (this.dying) return;
        // Waiting tokens configure while inactive, before Skeleton has created its runtime data.
        if (this.hero) {
            const held = this.held;
            this.current = ''; this.play(this.requested, this.requestedDuration);
            if (held) this.holdPose();
        }
    }
    setTeam(team: Team, assets: TroopAssets): void {
        if (team === this.team || !this.hero || !this.skeleton) return;
        this.team = team;
        this.skeleton.customMaterial = team === 1 ? assets.enemyMaterial(this.hero) : null;
    }
    configure(hero: HeroId, assets: TroopAssets, initial: 'idle' | 'walk' = 'idle', facingX = 1,
        cached = false, batch = true, reset = false): void {
        const same = this.hero === hero;
        this.hero = hero;
        // Apply before the early return too; never derive size from pose/weapon bounds.
        this.applyDisplayScale();
        if (same && this.cached === cached && this.batched === batch && !reset && !this.dying) return;
        this.clearAttackEffect();
        this.resetHitOpacity();
        this.dying = false; this.assets = assets;
        this.cached = cached; this.batched = batch;
        this.direction = 1;
        this.team = undefined;
        this.skeleton = this.getComponent(sp.Skeleton)!;
        assets.attachBatch(this.skeleton);
        this.skeleton.enableBatch = batch;
        this.skeleton.setAnimationCacheMode(cached ? sp.Skeleton.AnimationCacheMode.SHARED_CACHE : sp.Skeleton.AnimationCacheMode.REALTIME);
        if (this.skeleton.skeletonData !== assets.get(hero)) this.skeleton.skeletonData = assets.get(hero);
        this.setFacing(facingX);
        this.current = ''; this.play(initial);
    }
    setFacing(x: number): void {
        // Directional exports keep glyphs readable. Near-vertical motion retains its last side.
        if (Number.isFinite(x) && Math.abs(x) > .05) this.direction = x < 0 ? -1 : 1;
        this.turnDirection = 0; this.turnSeconds = 0; this.turnDistance = 0;
    }
    setMovementFacing(x: number, deltaX: number, dt: number): void {
        // Short avoidance steps and nearly vertical travel must not restart left/right clips.
        const candidate = Number.isFinite(x) && Math.abs(x) >= .2 ? Math.sign(x) : 0;
        if (!candidate || candidate === this.direction || Math.abs(deltaX) < .001) {
            this.turnDirection = 0; this.turnSeconds = 0; this.turnDistance = 0;
            return;
        }
        if (candidate !== this.turnDirection) {
            this.turnDirection = candidate; this.turnSeconds = 0; this.turnDistance = 0;
        }
        this.turnSeconds += dt; this.turnDistance += Math.abs(deltaX);
        if (this.turnSeconds + 1e-6 >= .12 && this.turnDistance >= 4) this.setFacing(candidate);
    }
    play(requested: 'idle' | 'walk' | 'born' | 'attack', duration?: number, restart = false): void {
        if (this.dying) return;
        this.requested = requested; this.requestedDuration = duration;
        this.held = false;
        // B_huopaoche exports its left-facing clips as the base names and right-facing clips with suffix 2.
        const useSecondClip = this.hero === 'huopaoche' ? this.direction > 0 : this.direction < 0;
        const directional = useSecondClip ? `${requested}2` : requested;
        // Stable clips are the hot path for a large army: avoid repeated native animation lookups.
        if (this.current === directional && !restart) {
            const speed = this.clipScale * this.speed;
            if (this.skeleton.timeScale !== speed) this.skeleton.timeScale = speed;
            return;
        }
        if (!this.skeleton?.findAnimation('idle')) return;
        const animation = this.skeleton.findAnimation(directional) ? directional
            : this.skeleton.findAnimation(requested) ? requested : 'idle';
        if (this.current === animation && !restart) {
            this.skeleton.timeScale = this.clipScale * this.speed;
            return;
        }
        const clip = this.skeleton.findAnimation(animation);
        this.clipScale = duration && clip ? clip.duration / duration : 1;
        this.skeleton.timeScale = this.clipScale * this.speed;
        const previous = this.current;
        const walkingTurn = previous.startsWith('walk') && animation.startsWith('walk');
        const oldEntry = walkingTurn && !this.skeleton.isAnimationCached() ? this.skeleton.getCurrent(0) : null;
        const oldDuration = oldEntry?.animation?.duration ?? 0;
        const phase = oldDuration > 0 ? (oldEntry!.trackTime % oldDuration) / oldDuration : 0;
        // Blend locomotion and attacks on the same side. A new attack still starts at time zero,
        // so its windup and arrow release stay aligned with the combat rules.
        if (previous && previous !== animation &&
            ((previous.endsWith('2') === animation.endsWith('2') &&
                ((previous.startsWith('walk') && requested === 'attack') || (previous.startsWith('attack') && requested === 'walk'))) ||
                (rangedAttack(this.hero!) && previous.startsWith('attack') && requested === 'idle')) &&
            !this.skeleton.isAnimationCached()) {
            this.skeleton.setMix(previous, animation, Math.min(.06, (duration ?? .3) * .2) * this.clipScale);
        }
        this.current = animation;
        const looping = requested === 'idle' || requested === 'walk';
        const entry = this.skeleton.setAnimation(0, animation, looping);
        if (walkingTurn && entry && clip) entry.trackTime = phase * clip.duration;
        const effectClip = this.effectClip(requested, animation);
        if (effectClip) this.playStateEffect(effectClip, animation, requested);
        else this.clearAttackEffect();
    }
    private effectClip(requested: 'idle' | 'walk' | 'born' | 'attack', animation: string): string | undefined {
        if (requested === 'idle') return undefined;
        const data = this.assets.attackEffect(this.hero!);
        if (!data) return undefined;
        const has = (name: string): boolean => !!data.getRuntimeData()?.findAnimation(name);
        if (has(animation)) return animation;
        if (has(requested)) return requested;
        if (requested === 'attack' && has('attack')) return 'attack';
        return undefined;
    }
    private playStateEffect(clip: string, bodyAnimation: string,
        requested: 'idle' | 'walk' | 'born' | 'attack'): void {
        const data = this.assets.attackEffect(this.hero!);
        if (!data) { this.clearAttackEffect(); return; }
        if (!this.attackFx) {
            const node = new Node('AttackEffect'); node.layer = this.node.layer;
            this.node.addChild(node); node.addComponent(UITransform);
            this.attackFx = node.addComponent(sp.Skeleton); this.attackFx.enableBatch = true;
            this.assets.attachBatch(this.attackFx);
            this.attackFx.setAnimationCacheMode(sp.Skeleton.AnimationCacheMode.SHARED_CACHE);
        }
        const fx = this.attackFx; fx.node.active = true;
        if (fx.skeletonData !== data) fx.skeletonData = data;
        const looping = requested === 'walk';
        fx.setCompleteListener(() => { if (!looping && isValid(fx.node, true)) fx.node.active = false; });
        // Liu Bei has one symmetric effect; only directional artwork with a missing left variant mirrors.
        fx.node.setScale(bodyAnimation.endsWith('2') && clip !== bodyAnimation ? -1 : 1, 1, 1);
        fx.timeScale = this.clipScale * this.speed; fx.setAnimation(0, clip, looping);
    }
    private clearAttackEffect(): void {
        if (isValid(this.attackFx, true)) { this.attackFx!.clearTracks(); this.attackFx!.node.active = false; }
    }
    setMineBlink(remaining?: number): void {
        if (!(remaining && remaining > 0)) {
            if (!this.blinking) return;
            this.blinking = false;
            this.hitFade = 0;
            if (this.opacity) this.opacity.opacity = 255;
            return;
        }
        const opacity = this.getComponent(UIOpacity) ?? this.addComponent(UIOpacity);
        if (!opacity) return;
        this.opacity = opacity;
        this.blinking = true;
        this.hitFade = 0;
        const dim = Math.floor(remaining * MINE_BLINK_TOGGLES_PER_SECOND) % 2 === 1;
        opacity.opacity = dim ? MINE_BLINK_MIN_OPACITY : 255;
    }
    playHit(minimumOpacity = BATTLE_FEEDBACK.hitOpacity, restart = false): void {
        if (this.hero === 'jiantalou' || this.dying || this.blinking || (!restart && this.hitFade > 0)) return;
        const opacity = this.getComponent(UIOpacity) ?? this.addComponent(UIOpacity);
        if (!opacity) return;
        this.opacity = opacity;
        this.hitMinOpacity = Math.max(0, Math.min(1, minimumOpacity));
        this.hitFade = HIT_FADE_SECONDS;
        opacity.opacity = Math.round(this.hitMinOpacity * 255);
    }
    private resetHitOpacity(): void {
        this.hitFade = 0;
        this.blinking = false;
        if (this.opacity) this.opacity.opacity = 255;
    }
    update(dt: number): void {
        if (this.blinking || this.hitFade <= 0 || !this.opacity) return;
        this.hitFade = Math.max(0, this.hitFade - dt * Math.max(0, this.speed));
        const progress = 1 - this.hitFade / HIT_FADE_SECONDS;
        const minimum = Math.round(this.hitMinOpacity * 255);
        this.opacity.opacity = Math.round(minimum + (255 - minimum) * progress);
    }
    playDeath(): number {
        if (!this.dying) {
            this.clearAttackEffect();
            this.resetHitOpacity();
            this.dying = true; this.held = false; this.clipScale = 1; this.current = '';
            const mineExplosion = this.hero === 'dilei' ? this.skeleton?.findAnimation('hit') : undefined;
            if (mineExplosion) {
                this.skeleton.timeScale = this.speed;
                this.skeleton.setAnimation(0, 'hit', false);
                return mineExplosion.duration;
            }
            this.skeleton.customMaterial = null;
            this.skeleton.setAnimationCacheMode(sp.Skeleton.AnimationCacheMode.SHARED_CACHE);
            this.skeleton.skeletonData = this.assets.death;
            this.skeleton.timeScale = this.speed;
            this.skeleton.setAnimation(0, 'animation', false);
        }
        return this.assets.deathDuration;
    }
    holdPose(): void {
        this.held = true;
        if (this.skeleton) this.skeleton.timeScale = 0;
        if (this.attackFx) this.attackFx.timeScale = 0;
    }
    wait(): void {
        // Waiting for a path is not a pause: finish the hopping walk cycle or the
        // current non-looping swing naturally instead of freezing it halfway through.
        this.held = false;
        if (this.skeleton) this.skeleton.timeScale = this.clipScale * this.speed;
    }
    setPlaybackScale(speed: number): void {
        this.speed = speed;
        const value = this.held ? 0 : this.clipScale * speed;
        if (this.skeleton && this.skeleton.timeScale !== value) this.skeleton.timeScale = value;
        if (this.attackFx) this.attackFx.timeScale = value;
    }
    onDisable(): void { this.clearAttackEffect(); this.resetHitOpacity(); }
    onDestroy(): void {
        if (this.attackFx) this.assets?.detachBatch(this.attackFx);
        if (this.skeleton) this.assets?.detachBatch(this.skeleton);
    }
}
