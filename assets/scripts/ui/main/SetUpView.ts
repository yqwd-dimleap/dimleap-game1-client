import { _decorator, isValid, Label, Sprite, SpriteFrame, Toggle } from 'cc';
import { UIBase } from '../UIBase';
import type { ResourceLoader } from '../../core/ResourceScope';
import type { PlayerProfile } from '../../model/player/PlayerProfile';
import type { AudioSettings } from '../../core/Save';
import { avatarPath, PLAYER_UI_BUNDLE } from '../common/PlayerUIAssets';
import { AudioService } from '../../audio/AudioService';

export interface SetupAudioPort {
    settings: Readonly<AudioSettings>;
    setMusic(enabled: boolean): void;
    setEffects(enabled: boolean): void;
}

@_decorator.ccclass('SetUpView')
export class SetUpView extends UIBase {
    private revision = 0;
    initialize(
        close: () => void,
        avatar: () => void,
        nickname: () => void,
        audio: SetupAudioPort,
        appVersion: string,
    ): void {
        this.bindUI();
        this.ui.at('bg/version_value', Label).string = appVersion;
        this.click('bg/btn_close', close);
        this.click('bg/btn_avatar_frame', avatar);
        this.click('bg/btn_modify', nickname);
        const music = this.ui.at('bg/Toggle_music', Toggle);
        const effects = this.ui.at('bg/Toggle_effect', Toggle);
        const musicNode = music.node, effectsNode = effects.node;
        music.setIsCheckedWithoutNotify(audio.settings.music);
        effects.setIsCheckedWithoutNotify(audio.settings.effects);
        const musicChanged = (): void => {
            AudioService.playButton();
            audio.setMusic(music.isChecked);
        };
        const effectsChanged = (): void => {
            const enabled = effects.isChecked;
            if (enabled) audio.setEffects(true);
            AudioService.playButton();
            if (!enabled) audio.setEffects(false);
        };
        musicNode.on(Toggle.EventType.TOGGLE, musicChanged, this);
        effectsNode.on(Toggle.EventType.TOGGLE, effectsChanged, this);
        this.own(() => {
            if (isValid(musicNode, true)) musicNode.off(Toggle.EventType.TOGGLE, musicChanged, this);
            if (isValid(effectsNode, true)) effectsNode.off(Toggle.EventType.TOGGLE, effectsChanged, this);
        });
    }
    renderAudio(settings: Readonly<AudioSettings>): void {
        this.ui.at('bg/Toggle_music', Toggle).setIsCheckedWithoutNotify(settings.music);
        this.ui.at('bg/Toggle_effect', Toggle).setIsCheckedWithoutNotify(settings.effects);
    }
    async renderPlayer(profile: Readonly<PlayerProfile>, resources: ResourceLoader): Promise<void> {
        const revision = ++this.revision;
        this.ui.at('bg/nickname', Label).string = profile.nickname;
        const avatar = await resources.load(PLAYER_UI_BUNDLE, avatarPath(profile.avatar), SpriteFrame);
        if (isValid(this, true) && revision === this.revision) this.ui.at('bg/avatar', Sprite).spriteFrame = avatar;
    }
    onDestroy(): void { this.revision++; super.onDestroy(); }
}
