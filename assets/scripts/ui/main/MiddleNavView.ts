import { _decorator, Button, director, game, Label, VideoPlayer } from 'cc';
import { GameTables } from '../../model/config/GameTables';
import type { SeasonState } from '../../model/season/SeasonState';
import { HOME_READY_EVENT, LOBBY_VISIBLE_EVENT } from '../../game/StartupFlow';
import { LoadingPanel } from '../loading/LoadingPanel';
import { MODAL_VISIBILITY_EVENT } from '../common/ModalHost';
import { MeritProgressBarView } from '../season/MeritProgressBarView';
import type { MeritProgressActions } from '../season/MeritProgressBarView';
import { UIBase } from '../UIBase';

/** The authored home battle entry owns its button; navigation stays in the controller. */
@_decorator.ccclass('MiddleNavView')
export class MiddleNavView extends UIBase {
    private battle!: Button;
    private progress?: MeritProgressBarView;
    private meritValue?: Label;
    private video?: VideoPlayer;
    private lobbyVisible = false;
    private modalVisible = false;
    onLoad(): void {
        (game as any).on(HOME_READY_EVENT, this.onHomeReady, this);
        (game as any).on(LOBBY_VISIBLE_EVENT, this.onLobbyVisible, this);
        (game as any).on(MODAL_VISIBILITY_EVENT, this.onModalVisibility, this);
        this.own(() => {
            (game as any).off(HOME_READY_EVENT, this.onHomeReady, this);
            (game as any).off(LOBBY_VISIBLE_EVENT, this.onLobbyVisible, this);
            (game as any).off(MODAL_VISIBILITY_EVENT, this.onModalVisibility, this);
        });
    }
    initialize(enterBattle: () => void, openSeason?: () => void, rewardActions: MeritProgressActions = {}): void {
        this.bindUI();
        this.battle = this.ui.at('btn_battle', Button);
        this.meritValue = this.ui.at('jungong_bg/bg_frame_1/jungong_value', Label);
        this.video = this.ui.at('VideoPlayer', VideoPlayer);
        this.video.node.active = false;
        this.click('btn_battle', enterBattle);
        this.progress = this.ui.at('jungong_bg/ScrollView/view/content/MeritProgressBar', MeritProgressBarView);
        this.progress.initialize(GameTables.current.milestones, {
            claim: reward => (rewardActions.claim ?? (() => openSeason?.()))(reward),
            detail: (reward, anchor) => (rewardActions.detail ?? ((_, __) => openSeason?.()))(reward, anchor),
        });
    }
    setEnabled(enabled: boolean): void { this.battle.interactable = enabled; }
    showVideo(): void {
        const player = this.video;
        if (!this.lobbyVisible || this.modalVisible || !player?.isValid || !this.node.activeInHierarchy) return;
        player.node.active = true;
        player.play();
    }
    hideVideo(): void {
        const player = this.video;
        if (!player?.isValid) return;
        if (player.node.activeInHierarchy) player.stop();
        player.node.active = false;
    }
    renderMerit(season: SeasonState): void {
        if (this.meritValue) this.meritValue.string = String(season.merit);
        this.progress?.render(season.merit, season.claimedMilestoneIds);
    }
    private onHomeReady(ready: boolean): void {
        if (!ready) {
            this.lobbyVisible = false;
            this.hideVideo();
            return;
        }
        // Initial startup still has the boot LoadingView above the lobby. It emits
        // LOBBY_VISIBLE_EVENT after hiding; later returns from battle can play now.
        const bootLoading = director.getScene()?.getComponentInChildren(LoadingPanel);
        if (bootLoading?.node.activeInHierarchy) return;
        this.lobbyVisible = true;
        this.showVideo();
    }
    private onLobbyVisible(): void {
        this.lobbyVisible = true;
        this.showVideo();
    }
    private onModalVisibility(visible: boolean): void {
        this.modalVisible = visible;
        if (visible) this.hideVideo();
        else this.showVideo();
    }
}
