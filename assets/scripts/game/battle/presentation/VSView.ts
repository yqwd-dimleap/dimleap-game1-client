import { _decorator, Component, isValid, SpriteFrame, sp } from 'cc';
import { ViewNodes } from '../../../ui/binding/ViewNodes';
import { BattleMatch, MATCH_TIMING } from '../../../model/battle/BattleMatch';
import { PlayerBadgeView } from './PlayerBadgeView';
import { AudioService } from '../../../audio/AudioService';
@_decorator.ccclass('VSView')
export class VSView extends Component {
    private cancel?: () => void;
    private spine?: sp.Skeleton;
    async play(match: BattleMatch, avatars: SpriteFrame[], data: sp.SkeletonData): Promise<void> {
        AudioService.play('turnStart', .58, 0);
        // VS backgrounds are authored on the prefab; only player badges are data-driven.
        const ui = new ViewNodes(this.node);
        ui.at('BluePlayer2', PlayerBadgeView).render(match.blue, avatars[match.blue.avatar - 1]);
        ui.at('RedPlayer2', PlayerBadgeView).render(match.red, avatars[match.red.avatar - 1]);
        const spine = ui.at('vs_ani', sp.Skeleton); spine.skeletonData = data;
        this.spine = spine;
        // The prefab keeps vs_ani inactive and has no default animation so instantiation
        // cannot auto-play it. The view activates and starts the clip exactly once here.
        spine.node.active = true;
        spine.clearTracks();
        spine.setToSetupPose();
        const animation = spine.findAnimation('VS');
        if (!animation || animation.duration <= 0) throw new Error('VS 动画缺失或时长无效');
        // Native 0.5s clip, followed by a 1.5s hold on its final pose.
        spine.timeScale = 1;
        await new Promise<void>((resolve, reject) => {
            const finish = (): void => {
                this.cancel = undefined;
                if (this.spine === spine) this.spine = undefined;
                resolve();
            };
            this.cancel = () => {
                this.unschedule(finish);
                if (isValid(spine, true)) spine.setCompleteListener(() => {});
                if (spine.node.isValid) spine.node.active = false;
                if (this.spine === spine) this.spine = undefined;
                this.cancel = undefined; reject(new Error('VS view disposed'));
            };
            spine.setCompleteListener(entry => {
                if (entry.animation?.name !== 'VS') return;
                spine.setCompleteListener(() => {});
                this.scheduleOnce(finish, MATCH_TIMING.vsHold);
            });
            spine.setAnimation(0, 'VS', false);
        });
    }
    onDisable(): void { this.cancel?.(); }
    onDestroy(): void {
        this.cancel?.();
        this.cancel = undefined;
        const spine = this.spine;
        this.spine = undefined;
        if (spine?.node.isValid) spine.node.active = false;
    }
}
