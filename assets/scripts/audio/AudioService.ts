import { AudioClip, AudioSource, director, Node } from 'cc';
import { DEBUG } from 'cc/env';
import { BUNDLES } from '../core/Bundles';
import type { Res } from '../core/Res';
import type { AudioSettings } from '../core/Save';
import type { HeroId } from '../model/battle/types';
import { AUDIO_CLIPS, AUDIO_CUES, AudioClipName, AudioCue, MusicName } from './AudioCatalog';

const MUSIC_VOLUME = .28;
const SFX_VOLUME = .78;

const UI_AUDIO_PATH = 'audio/';
const UI_AUDIO_CLIPS = new Set<string>([
    AUDIO_CLIPS.button,
    AUDIO_CLIPS.musicMenu,
]);

const HERO_ATTACK_CUES: Record<HeroId, AudioCue> = {
    swordsman: 'attackLight',
    archer: 'attackArcher',
    cavalry: 'attackDagger',
    shield: 'attackDagger',
    gongnuche: 'attackArcher',
    huopaoche: 'attackShoot',
    guanyu: 'attackHeavy',
    zhangfei: 'attackHeavy',
    liubei: 'attackLight',
    lvbu: 'attackHeavy',
    huangzhong: 'attackArcher',
    zhugeliang: 'attackWhoosh',
    simayi: 'attackWhoosh',
    caocao: 'attackHeavy',
    sunquan: 'attackArcher',
    zhaoyun: 'attackHeavy',
    zhouyu: 'attackWhoosh',
    xiaoqiao: 'attackWhoosh',
    dianwei: 'attackHeavy',
    jiantalou: 'attackJiantalou',
    huotongbing: 'attackHuotongbing',
    dilei: 'attackShoot',
    xiangbing: 'attackXiangbing',
    cike: 'attackCike',
};
const HERO_TELEPORT_CUES: Partial<Record<HeroId, AudioCue>> = { cike: 'cikeTeleport' };

const ESSENTIAL_CLIPS: readonly string[] = [
    AUDIO_CLIPS.musicMenu, AUDIO_CLIPS.button,
    AUDIO_CLIPS.cardUncover, AUDIO_CLIPS.increaseNumber, AUDIO_CLIPS.popupShow,
    AUDIO_CLIPS.wheelSpin,
    AUDIO_CLIPS.matchmakingStart, AUDIO_CLIPS.matchmakingRoll, AUDIO_CLIPS.playerFound,
    AUDIO_CLIPS.turnStart, AUDIO_CLIPS.roundStart, AUDIO_CLIPS.battleStart,
    AUDIO_CLIPS.roundWon, AUDIO_CLIPS.roundLost, AUDIO_CLIPS.playerWon, AUDIO_CLIPS.playerLost,
    AUDIO_CLIPS.archerAttackOne, AUDIO_CLIPS.roudVs,
    AUDIO_CLIPS.tokenSpawn, AUDIO_CLIPS.tokenSpawnUnits, AUDIO_CLIPS.slingRelease,
    ...AUDIO_CUES.attackLight, ...AUDIO_CUES.attackHeavy, ...AUDIO_CUES.attackArcher,
    ...AUDIO_CUES.attackWhoosh, ...AUDIO_CUES.attackCike, ...AUDIO_CUES.attackJiantalou,
    ...AUDIO_CUES.attackHuotongbing, ...AUDIO_CUES.attackXiangbing,
    ...AUDIO_CUES.cikeTeleport, ...AUDIO_CUES.dileiExplosion, ...AUDIO_CUES.impact,
];

function clipLocation(name: string): { bundle: string; path: string } {
    return UI_AUDIO_CLIPS.has(name)
        ? { bundle: BUNDLES.ui, path: `${UI_AUDIO_PATH}${name}` }
        : { bundle: BUNDLES.audio, path: name };
}

function pick<T>(values: readonly T[]): T {
    return values[Math.floor(Math.random() * values.length)];
}

function now(): number {
    return globalThis.performance?.now?.() ?? Date.now();
}

/**
 * App-lifetime music and one-shot sound effects. Audio data stays in the
 * application resource scope; scene transitions only replace visual nodes.
 */
export class AudioService {
    private static readonly singleton = new AudioService();
    private res?: Res;
    private musicEnabled = true;
    private effectsEnabled = true;
    private root?: Node;
    private music?: AudioSource;
    private sfx?: AudioSource;
    private clips = new Map<string, Promise<AudioClip>>();
    private lastPlayed = new Map<string, number>();
    private lastCue?: string;
    private lastClipPlayed?: string;
    private recentCues: Array<{ cue: string; clip: string; at: number }> = [];
    private requestedMusic?: MusicName;
    private musicRequest = 0;
    private musicPauseDepth = 0;
    private preloadStarted = false;
    private combatPreloadStarted = false;

    static configure(res: Res, settings: Readonly<AudioSettings>): void {
        AudioService.singleton.configure(res, settings);
    }

    static setMusicEnabled(enabled: boolean): void {
        AudioService.singleton.setMusicEnabled(enabled);
    }

    static setEffectsEnabled(enabled: boolean): void {
        AudioService.singleton.setEffectsEnabled(enabled);
    }

    static play(cue: AudioCue, volume = 1, minimumGapMs = 55): void {
        AudioService.singleton.play(cue, volume, minimumGapMs);
    }

    static playButton(volume = .72): void {
        AudioService.play('button', volume, 80);
    }

    static stopEffects(): void {
        AudioService.singleton.sfx?.stop();
        AudioService.singleton.syncDebugState();
    }

    static playHeroAttack(hero: HeroId): void {
        AudioService.singleton.playHeroAttack(hero);
    }

    static playHeroTeleport(hero: HeroId): void {
        AudioService.singleton.playHeroTeleport(hero);
    }

    static playImpact(hero: HeroId, splash = 0): void {
        AudioService.singleton.playImpact(hero, splash);
    }

    static playMusic(name: MusicName): void {
        AudioService.singleton.playMusic(name);
    }

    static stopMusic(): void {
        AudioService.singleton.stopMusic();
    }

    static pauseMusic(): void {
        AudioService.singleton.pauseMusic();
    }

    static resumeMusic(): void {
        AudioService.singleton.resumeMusic();
    }

    static preloadCombat(): void {
        AudioService.singleton.startCombatPreload();
    }

    private configure(res: Res, settings: Readonly<AudioSettings>): void {
        this.res = res;
        this.musicEnabled = settings.music;
        this.effectsEnabled = settings.effects;
        if (!this.musicEnabled) this.suspendMusic();
        if (!this.effectsEnabled) this.sfx?.stop();
        this.startPreload();
        this.syncDebugState();
    }

    private setMusicEnabled(enabled: boolean): void {
        if (this.musicEnabled === enabled) return;
        this.musicEnabled = enabled;
        if (!enabled) this.suspendMusic();
        else if (this.requestedMusic) this.playMusic(this.requestedMusic);
        this.syncDebugState();
    }

    private setEffectsEnabled(enabled: boolean): void {
        if (this.effectsEnabled === enabled) return;
        this.effectsEnabled = enabled;
        if (!enabled) this.sfx?.stop();
        this.syncDebugState();
    }

    private play(cue: AudioCue, volume: number, minimumGapMs: number): void {
        if (!this.canPlayEffects()) return;
        const key = `cue:${cue}`, stamp = now();
        if (stamp - (this.lastPlayed.get(key) ?? -Infinity) < minimumGapMs) return;
        this.lastPlayed.set(key, stamp);
        const clip = pick(AUDIO_CUES[cue]);
        this.lastCue = cue;
        this.lastClipPlayed = clip;
        if (DEBUG) {
            this.recentCues.push({ cue, clip, at: stamp });
            if (this.recentCues.length > 24) this.recentCues.shift();
        }
        this.syncDebugState();
        this.playClip(clip as AudioClipName, volume);
    }

    private playHeroAttack(hero: HeroId): void {
        if (!this.canPlayEffects()) return;
        const stamp = now(), key = 'combat:attack';
        if (stamp - (this.lastPlayed.get(key) ?? -Infinity) < 70) return;
        this.lastPlayed.set(key, stamp);
        this.playClip(pick(AUDIO_CUES[HERO_ATTACK_CUES[hero]]) as AudioClipName, .7);
    }

    private playHeroTeleport(hero: HeroId): void {
        if (!this.canPlayEffects()) return;
        const cue = HERO_TELEPORT_CUES[hero];
        if (!cue) return;
        const stamp = now(), key = 'combat:teleport';
        if (stamp - (this.lastPlayed.get(key) ?? -Infinity) < 70) return;
        this.lastPlayed.set(key, stamp);
        this.playClip(pick(AUDIO_CUES[cue]) as AudioClipName, .7);
    }

    private playImpact(hero: HeroId, splash: number): void {
        if (!this.canPlayEffects()) return;
        if (hero === 'dilei') {
            const stamp = now(), key = 'combat:mineExplosion';
            if (stamp - (this.lastPlayed.get(key) ?? -Infinity) < 55) return;
            this.lastPlayed.set(key, stamp);
            this.playClip(pick(AUDIO_CUES.dileiExplosion) as AudioClipName, .82);
            return;
        }
        const stamp = now(), key = 'combat:impact';
        if (stamp - (this.lastPlayed.get(key) ?? -Infinity) < 55) return;
        this.lastPlayed.set(key, stamp);
        const explosive = splash > 0 || hero === 'huopaoche' || hero === 'huotongbing' ||
            hero === 'zhugeliang' || hero === 'simayi';
        this.playClip(pick(AUDIO_CUES[explosive ? 'explode' : 'impact']) as AudioClipName, explosive ? .72 : .58);
    }

    private playMusic(name: MusicName): void {
        this.requestedMusic = name;
        if (!this.canPlayMusic()) return;
        const request = ++this.musicRequest;
        if (this.music?.clip?.name === name && this.music.playing) return;
        void this.loadClip(name).then(clip => {
            if (request !== this.musicRequest || !this.canPlayMusic()) return;
            const source = this.ensureSources().music;
            if (source.clip !== clip) source.clip = clip;
            source.loop = true;
            source.volume = MUSIC_VOLUME;
            if (!source.playing) source.play();
            this.syncDebugState();
        }).catch(error => console.warn(`[Audio] music load failed: ${name}`, error));
    }

    private stopMusic(): void {
        this.requestedMusic = undefined;
        this.musicRequest++;
        this.music?.stop();
        if (this.music) this.music.clip = null;
        this.syncDebugState();
    }

    private pauseMusic(): void {
        this.musicPauseDepth++;
        if (this.musicPauseDepth > 1) return;
        // Invalidate an in-flight music start so it cannot begin while the ad is open.
        this.musicRequest++;
        this.music?.pause();
        this.syncDebugState();
    }

    private resumeMusic(): void {
        if (this.musicPauseDepth === 0) return;
        this.musicPauseDepth--;
        if (this.musicPauseDepth === 0 && this.requestedMusic) this.playMusic(this.requestedMusic);
        this.syncDebugState();
    }

    private playClip(name: AudioClipName, volume: number): void {
        if (!this.canPlayEffects()) return;
        void this.loadClip(name).then(clip => {
            if (!this.canPlayEffects()) return;
            this.ensureSources().sfx.playOneShot(clip, Math.max(0, Math.min(1, volume * SFX_VOLUME)));
        }).catch(error => console.warn(`[Audio] clip load failed: ${name}`, error));
    }

    private loadClip(name: string): Promise<AudioClip> {
        const res = this.res;
        if (!res) return Promise.reject(new Error('AudioService is not configured'));
        const location = clipLocation(name);
        const cacheKey = `${location.bundle}:${location.path}`;
        const cached = this.clips.get(cacheKey);
        if (cached) return cached;
        const task = res.load(location.bundle, location.path, AudioClip, undefined, 'normal');
        this.clips.set(cacheKey, task);
        void task.then(() => this.syncDebugState(), () => {});
        task.catch(() => { if (this.clips.get(cacheKey) === task) this.clips.delete(cacheKey); });
        return task;
    }

    private startPreload(): void {
        if (this.preloadStarted || !this.res) return;
        this.preloadStarted = true;
        void (async () => {
            try {
                // Only local lobby audio belongs on the first-screen critical path.
                await this.res!.bundle(BUNDLES.ui);
                await Promise.all(Array.from(UI_AUDIO_CLIPS).map(name => this.loadClip(name)));
            } catch (error) {
                console.warn('[Audio] preload failed; will retry on first cue', error);
                this.preloadStarted = false;
            }
        })();
    }

    private startCombatPreload(): void {
        if (this.combatPreloadStarted || !this.res) return;
        this.combatPreloadStarted = true;
        void (async () => {
            try {
                await this.res!.bundle(BUNDLES.audio);
                const names = Array.from(new Set(ESSENTIAL_CLIPS));
                await Promise.all(names.map(name => this.loadClip(name).catch(error => {
                    console.warn(`[Audio] essential clip failed: ${name}`, error);
                })));
            } catch (error) {
                console.warn('[Audio] combat preload failed; clips load on first cue', error);
                this.combatPreloadStarted = false;
            }
        })();
    }

    private canPlayMusic(): boolean {
        return this.musicEnabled && this.musicPauseDepth === 0 && !!this.res;
    }

    private canPlayEffects(): boolean {
        return this.effectsEnabled && !!this.res;
    }

    private ensureSources(): { music: AudioSource; sfx: AudioSource } {
        if (this.music && this.sfx) return { music: this.music, sfx: this.sfx };
        let root = this.root;
        if (!root?.isValid) {
            const scene = director.getScene();
            if (!scene) throw new Error('AudioService requires an active scene');
            root = scene.getChildByName('PersistentAudio') ?? new Node('PersistentAudio');
            if (!root.parent) {
                scene.addChild(root);
                director.addPersistRootNode(root);
            }
            this.root = root;
        }
        this.music = root.getComponent(AudioSource) ?? root.addComponent(AudioSource);
        this.music.playOnAwake = false;
        this.music.loop = true;
        this.music.volume = MUSIC_VOLUME;
        this.sfx = root.getComponents(AudioSource)[1] ?? root.addComponent(AudioSource);
        this.sfx.playOnAwake = false;
        this.sfx.loop = false;
        this.sfx.volume = SFX_VOLUME;
        return { music: this.music, sfx: this.sfx };
    }

    private suspendMusic(): void {
        this.musicRequest++;
        this.music?.stop();
        this.syncDebugState();
    }

    private syncDebugState(): void {
        if (!DEBUG || typeof document === 'undefined') return;
        document.documentElement.dataset.runeAudio = JSON.stringify({
            musicEnabled: this.musicEnabled,
            effectsEnabled: this.effectsEnabled,
            loaded: this.clips.size,
            lastCue: this.lastCue ?? null,
            lastClip: this.lastClipPlayed ?? null,
            recentCues: this.recentCues,
            music: this.music ? {
                name: this.music.clip?.name ?? null,
                playing: this.music.playing,
            } : null,
        });
    }
}

