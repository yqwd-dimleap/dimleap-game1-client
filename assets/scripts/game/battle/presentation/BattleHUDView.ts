import {
    _decorator,
    Button,
    Component,
    isValid,
    Label,
    Node,
    ProgressBar,
    sp,
    Tween,
    tween,
    UIOpacity,
    Vec3,
} from 'cc';
import { GM_VISIBLE } from '../../../core/Gm';
import { ViewNodes } from '../../../ui/binding/ViewNodes';
import type { BattleMatch } from '../../../model/battle/BattleMatch';
import { visibleRoundIconSlots } from '../../../model/battle/BattleSeries';
import type { Team } from '../../../model/battle/types';
type TurnSpineSkin = 'duishou' | 'wode';
const BANNER_HOLD_SECONDS = .5;
@_decorator.ccclass('BattleHUDView')
export class BattleHUDView extends Component {
    private ui?: ViewNodes;
    private turnKey = '';
    private roundTurnBanner?: sp.Skeleton;
    private roundTurnLegacy?: Node;
    private turnBanner?: sp.Skeleton;
    private turnSpineSkin: TurnSpineSkin | '' = '';
    private sequenceRequest = 0;
    private turnRequest = 0;
    private introRunning = false;
    private pendingTurn?: { team: Team; deploying: boolean };
    private forceWinner?: (winner: Team) => void;
    private redWinNode?: Node;
    private blueWinNode?: Node;
    private readonly chooseRedWin = (): void => this.forceWinner?.(1);
    private readonly chooseBlueWin = (): void => this.forceWinner?.(0);
    private onPause?: () => void;
    private pauseNode?: Node;
    private blueCd?: Node;
    private redCd?: Node;
    private blueCdBar?: ProgressBar;
    private redCdBar?: ProgressBar;
    private blueCdLabel?: Label;
    private redCdLabel?: Label;
    private maxLives = 2;
    get introReady(): boolean { return !this.introRunning; }
    private get nodes(): ViewNodes { return this.ui ?? (this.ui = new ViewNodes(this.node)); }
    initialize(match: BattleMatch, onPause: () => void, forceWinner?: (winner: Team) => void,
        allowPause = true, maxLives = 2): void {
        this.dispose(); this.onPause = onPause;
        this.maxLives = Math.max(2, Math.min(3, Math.floor(maxLives)));
        this.forceWinner = forceWinner;
        this.pauseNode = this.node.getChildByPath('battle_info/blue_cd_node/btn_pause')
            ?? this.node.getChildByPath('battle_info/btn_pause')
            ?? this.node.getChildByName('btn_pause')
            ?? this.node.getChildByName('Button')
            ?? undefined;
        if (!this.pauseNode?.getComponent(Button))
            throw new Error('BattleHUD requires battle_info/blue_cd_node/btn_pause (or legacy btn_pause/Button)');
        this.pauseNode.active = allowPause;
        if (allowPause) this.pauseNode.on(Button.EventType.CLICK, onPause);
        this.roundTurnBanner = this.nodes.at('round_1_ani', sp.Skeleton);
        this.turnBanner = this.nodes.at('round_2_ani', sp.Skeleton);
        this.roundTurnLegacy = this.node.getChildByName('round_turn_bg') ?? undefined;
        this.roundTurnBanner.node.active = false;
        this.turnBanner.node.active = false;
        this.hideLegacyBanners();
        this.nodes.at('battle_info/BluePlayerName', Label).string = match.blue.nickname;
        this.nodes.at('battle_info/RedPlayerName', Label).string = match.red.nickname;
        this.redWinNode = this.nodes.path('btn_red_win'); this.blueWinNode = this.nodes.path('btn_blue_win');
        this.blueCd = this.node.getChildByPath('battle_info/blue_cd_node/blue_cd')
            ?? this.node.getChildByPath('battle_info/blue_cd')
            ?? this.node.getChildByName('blue_cd')
            ?? undefined;
        this.redCd = this.node.getChildByPath('battle_info/red_cd') ?? this.node.getChildByName('red_cd') ?? undefined;
        this.blueCdBar = this.blueCd?.getChildByPath('ProgressBar')?.getComponent(ProgressBar) ?? undefined;
        this.redCdBar = this.redCd?.getChildByPath('ProgressBar')?.getComponent(ProgressBar) ?? undefined;
        this.blueCdLabel = this.blueCd?.getChildByPath('ProgressBar/cd')?.getComponent(Label) ?? undefined;
        this.redCdLabel = this.redCd?.getChildByPath('ProgressBar/cd')?.getComponent(Label) ?? undefined;
        if (!this.blueCd || !this.redCd || !this.blueCdBar || !this.redCdBar || !this.blueCdLabel || !this.redCdLabel)
            throw new Error('BattleHUD requires battle_info/blue_cd_node/blue_cd and battle_info/red_cd countdown nodes');
        this.hideCountdown();
        // 强制胜负只是 GM 工具，总开关关闭时整颗节点隐藏，避免误触。
        this.redWinNode.active = GM_VISIBLE; this.blueWinNode.active = GM_VISIBLE;
        if (GM_VISIBLE) {
            this.redWinNode.on(Button.EventType.CLICK, this.chooseRedWin);
            this.blueWinNode.on(Button.EventType.CLICK, this.chooseBlueWin);
        }
        this.setSeriesLives([this.maxLives, this.maxLives]);
    }
    showRound(round: number, team: Team, deploying = true): void {
        const request = ++this.sequenceRequest;
        this.turnRequest++;
        this.turnKey = ''; this.pendingTurn = { team, deploying };
        this.hideTurnSpine();
        this.introRunning = true;
        this.playRoundTurnSpine(round, () => {
            if (request !== this.sequenceRequest || !isValid(this, true)) return;
            this.scheduleOnce(() => {
                if (request !== this.sequenceRequest || !isValid(this, true)) return;
                this.hideRoundTurnSpine(() => {
                    if (request !== this.sequenceRequest || !isValid(this, true)) return;
                    const pending = this.pendingTurn;
                    this.pendingTurn = undefined;
                    if (pending) this.presentTurn(pending.team, pending.deploying, request);
                    else this.finishRoundIntro(request);
                });
            }, BANNER_HOLD_SECONDS);
        });
    }
    turn(team: Team, deploying: boolean): void {
        if (this.pendingTurn) { this.pendingTurn = { team, deploying }; return; }
        this.presentTurn(team, deploying);
    }
    countdown(team: Team, remaining: number, total: number): void {
        if (!this.blueCd || !this.redCd) return;
        this.blueCd.active = team === 0;
        this.redCd.active = team === 1;
        const bar = team === 0 ? this.blueCdBar : this.redCdBar;
        const label = team === 0 ? this.blueCdLabel : this.redCdLabel;
        const seconds = Math.max(0, Math.ceil(remaining));
        if (bar) bar.progress = total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 0;
        if (label) label.string = `${seconds}s`;
    }
    hideCountdown(): void {
        if (this.blueCd?.isValid) this.blueCd.active = false;
        if (this.redCd?.isValid) this.redCd.active = false;
    }
    private presentTurn(team: Team, deploying: boolean, sequence = 0): void {
        const key = `${team}:${deploying}`; if (this.turnKey === key) return; this.turnKey = key;
        if (deploying) {
            this.playTurnSpine(team === 0 ? 'wode' : 'duishou', sequence);
        } else {
            this.hideTurnSpine();
            this.finishRoundIntro(sequence);
        }
    }
    hideRoundTurn(immediate = false): void {
        this.sequenceRequest++;
        this.introRunning = false;
        this.pendingTurn = undefined;
        this.hideCountdown();
        if (immediate) {
            this.stopSpine(this.roundTurnBanner);
            this.stopLegacyRoundTurn();
        }
        else this.hideRoundTurnSpine();
    }
    status(text: string): void {
        const label = this.node.getChildByName('Status')?.getComponent(Label);
        if (label) label.string = /失败|返回主界面/.test(text) ? text : '';
    }
    setSeriesLives(lives: readonly [number, number]): void {
        this.maxLives = Math.max(2, Math.min(3, Math.max(this.maxLives, lives[0], lives[1])));
        for (const team of [0, 1] as const) {
            const root = `battle_info/${team === 0 ? 'Blue' : 'Red'}PlayerRound`;
            const visible = new Set(visibleRoundIconSlots(this.maxLives, lives[team]));
            for (const index of [0, 1, 2]) {
                this.nodes.path(`${root}/round_${index}`).active = visible.has(index);
            }
        }
    }
    dispose(): void {
        this.sequenceRequest++; this.turnRequest++;
        this.hideRoundTurn(true);
        this.stopSpine(this.roundTurnBanner);
        this.stopSpine(this.turnBanner);
        this.roundTurnBanner = undefined; this.turnBanner = undefined; this.turnSpineSkin = '';
        this.stopLegacyRoundTurn();
        this.roundTurnLegacy = undefined;
        if (this.onPause && isValid(this.pauseNode, true)) this.pauseNode!.off(Button.EventType.CLICK, this.onPause);
        if (isValid(this.redWinNode, true)) this.redWinNode!.off(Button.EventType.CLICK, this.chooseRedWin);
        if (isValid(this.blueWinNode, true)) this.blueWinNode!.off(Button.EventType.CLICK, this.chooseBlueWin);
        this.onPause = undefined; this.pauseNode = undefined;
        this.forceWinner = undefined; this.redWinNode = undefined; this.blueWinNode = undefined;
        this.blueCd = this.redCd = undefined;
        this.blueCdBar = this.redCdBar = undefined;
        this.blueCdLabel = this.redCdLabel = undefined;
        this.maxLives = 2;
    }
    onDestroy(): void { this.dispose(); }

    private playRoundTurnSpine(round: number, onComplete: () => void): void {
        const value = Math.max(1, Math.min(5, Math.floor(round)));
        if (value >= 4 && this.roundTurnLegacy) {
            this.playLegacyRoundTurn(value, onComplete);
            return;
        }
        this.stopLegacyRoundTurn();
        this.stopSpine(this.roundTurnBanner);
        this.playSpine(this.roundTurnBanner, 'born', String(value), onComplete);
    }

    private hideRoundTurnSpine(onComplete?: () => void): void {
        const legacy = this.roundTurnLegacy;
        if (legacy?.active) {
            const opacity = legacy.getComponent(UIOpacity);
            Tween.stopAllByTarget(legacy);
            if (!opacity) {
                legacy.active = false;
                onComplete?.();
                return;
            }
            Tween.stopAllByTarget(opacity);
            tween(opacity).to(.15, { opacity: 0 }).call(() => {
                if (isValid(legacy, true)) legacy.active = false;
                opacity.opacity = 255;
                if (isValid(this, true)) onComplete?.();
            }).start();
            return;
        }
        const skeleton = this.roundTurnBanner;
        const owner = skeleton && isValid(skeleton, true) ? skeleton.node : null;
        if (!skeleton || !owner?.active || !skeleton.findAnimation('out')) {
            if (owner) owner.active = false;
            onComplete?.();
            return;
        }
        this.playSpineOnce(skeleton, 'out', () => {
            if (skeleton && isValid(skeleton, true) && skeleton.node) skeleton.node.active = false;
            onComplete?.();
        });
    }

    private playLegacyRoundTurn(value: number, onComplete: () => void): void {
        const root = this.roundTurnLegacy;
        if (!root) {
            this.stopSpine(this.roundTurnBanner);
            this.playSpine(this.roundTurnBanner, 'born', String(Math.min(4, value)), onComplete);
            return;
        }
        this.stopSpine(this.roundTurnBanner);
        Tween.stopAllByTarget(root);
        const opacity = root.getComponent(UIOpacity) ?? root.addComponent(UIOpacity);
        Tween.stopAllByTarget(opacity);
        root.active = true;
        root.setScale(.86, .86, 1);
        opacity.opacity = 0;
        this.setLegacyRoundTurnNodes(root, value);
        tween(root).to(.18, { scale: new Vec3(1, 1, 1) }, { easing: 'quadOut' }).start();
        tween(opacity).to(.18, { opacity: 255 }).call(() => {
            if (isValid(this, true)) onComplete();
        }).start();
    }

    private setLegacyRoundTurnNodes(root: Node, value: number): void {
        const title = root.getChildByName('round_turn_title');
        if (title) title.active = true;
        for (const index of [1, 2, 3, 4, 5]) {
            const node = root.getChildByName(`round_turn_${index}`);
            if (!node) throw new Error(`BattleHUD round_turn_bg missing round_turn_${index}`);
            node.active = index === value;
        }
    }

    private stopLegacyRoundTurn(): void {
        const root = this.roundTurnLegacy;
        if (!root || !isValid(root, true)) return;
        Tween.stopAllByTarget(root);
        const opacity = root.getComponent(UIOpacity);
        if (opacity) {
            Tween.stopAllByTarget(opacity);
            opacity.opacity = 255;
        }
        root.setScale(1, 1, 1);
        root.active = false;
    }

    private playTurnSpine(skin: TurnSpineSkin, sequence = 0): void {
        const request = ++this.turnRequest;
        this.turnSpineSkin = skin;
        this.playSpine(this.turnBanner, 'born', skin, () => {
            if (request !== this.turnRequest || !isValid(this, true)) return;
            this.scheduleOnce(() => {
                if (request !== this.turnRequest || !isValid(this, true)) return;
                this.playSpineOnce(this.turnBanner, 'out', () => {
                    if (request !== this.turnRequest || !isValid(this, true)) return;
                    if (this.turnBanner && this.turnBanner.node) this.turnBanner.node.active = false;
                    this.turnSpineSkin = '';
                    this.finishRoundIntro(sequence);
                });
            }, BANNER_HOLD_SECONDS);
        });
    }

    private hideTurnSpine(): void {
        this.turnRequest++;
        if (this.turnSpineSkin) this.playSpineOnce(this.turnBanner, 'out');
        this.turnSpineSkin = '';
    }

    private playSpine(skeleton: sp.Skeleton | undefined, clip: string, skin: string, onComplete?: () => void): void {
        if (!skeleton?.skeletonData) throw new Error(`BattleHUD Spine data missing for ${clip}`);
        const node = skeleton.node;
        node.active = true;
        skeleton.setAnimationCacheMode(sp.Skeleton.AnimationCacheMode.REALTIME);
        skeleton.paused = false; skeleton.timeScale = 1;
        skeleton.clearTracks(); skeleton.setSkin(skin); skeleton.setToSetupPose();
        if (!skeleton.findAnimation(clip)) throw new Error(`BattleHUD Spine animation missing: ${clip}`);
        this.listenForCompletion(skeleton, clip, onComplete);
        skeleton.setAnimation(0, clip, false);
    }

    private playSpineOnce(skeleton: sp.Skeleton | undefined, clip: string, onComplete?: () => void): void {
        const owner = skeleton && isValid(skeleton, true) ? skeleton.node : null;
        if (!skeleton?.skeletonData || !owner?.active || !skeleton.findAnimation(clip)) return;
        skeleton.paused = false; skeleton.timeScale = 1;
        skeleton.clearTracks(); skeleton.setToSetupPose();
        this.listenForCompletion(skeleton, clip, onComplete);
        skeleton.setAnimation(0, clip, false);
    }

    private listenForCompletion(skeleton: sp.Skeleton, clip: string, onComplete?: () => void): void {
        skeleton.setCompleteListener(() => {});
        if (!onComplete) return;
        skeleton.setCompleteListener(entry => {
            if (entry.animation?.name !== clip || !isValid(this, true)) return;
            skeleton.setCompleteListener(() => {});
            onComplete();
        });
    }

    private finishRoundIntro(sequence: number): void {
        if (sequence === this.sequenceRequest) this.introRunning = false;
    }

    private stopSpine(skeleton: sp.Skeleton | undefined): void {
        if (!skeleton || !isValid(skeleton, true)) return;
        skeleton.clearTracks();
        skeleton.node.active = false;
    }

    private hideLegacyBanners(): void {
        for (const name of ['round_turn_bg', 'cannot_turn', 'blue_turn', 'red_turn']) {
            const node = this.node.getChildByName(name);
            if (node) node.active = false;
        }
    }
}
