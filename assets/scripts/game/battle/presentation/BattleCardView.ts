import { _decorator, Color, Component, Button, Label, Sprite, SpriteFrame, isValid } from 'cc';
import { ViewNodes } from '../../../ui/binding/ViewNodes';
import { HeroId } from '../../../model/battle/types';
import { heroCardTier, heroStats } from '../../../model/hero/HeroProgress';
import { AudioService } from '../../../audio/AudioService';
export type BattleCardFrames = Partial<Record<1 | 2 | 3 | 4, SpriteFrame>>;
const DISABLED_GRAY_TINT = new Color(100, 100, 100, 255);
@_decorator.ccclass('BattleCardView')
export class BattleCardView extends Component {
    private ui?: ViewNodes;
    private choose?: () => void;
    initialize(choose: () => void): void {
        this.dispose();
        const click = (): void => { AudioService.playButton(.65); choose(); };
        this.choose = click;
        this.node.on(Button.EventType.CLICK, click);
    }
    render(
        id: HeroId,
        level: number,
        icon: SpriteFrame | null,
        enabled: boolean,
        frames: BattleCardFrames,
        grayscale = false,
    ): void {
        const ui = this.ui ?? (this.ui = new ViewNodes(this.node)), hero = heroStats(id, level);
        const frame = frames[heroCardTier(id)];
        if (frame) ui.at('hero_frame', Sprite).spriteFrame = frame;
        const sprite = ui.at('hero/hero_icon', Sprite); sprite.spriteFrame = icon; sprite.enabled = !!icon;
        const glyph = ui.at('hero/hero_icon/Fallback', Label); glyph.string = hero.name; glyph.node.active = !icon;
        ui.at('hero/amoutn_icon/amount', Label).string = "+" + String(hero.count);
        ui.at('hero/action_point', Label).string = String(hero.cost);
        this.getComponent(Button)!.interactable = enabled;
        for (const sprite of this.node.getComponentsInChildren(Sprite)) {
            sprite.grayscale = grayscale;
            sprite.color = grayscale ? DISABLED_GRAY_TINT : Color.WHITE;
        }
    }
    dispose(): void { if (this.choose && isValid(this.node, true)) this.node.off(Button.EventType.CLICK, this.choose); this.choose = undefined; }
    onDestroy(): void { this.dispose(); }
}
