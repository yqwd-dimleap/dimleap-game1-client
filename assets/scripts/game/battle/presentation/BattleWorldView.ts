import { _decorator, Camera, Component, Graphics, instantiate, Node, Prefab, UITransform } from 'cc';
import { ViewNodes } from '../../../ui/binding/ViewNodes';
import { Team } from '../../../model/config/PrototypeConfig';
import { HeroDeckView } from './HeroDeckView';
import { SelectedHeroCarouselView } from './SelectedHeroCarouselView';
import { SlingshotView } from './SlingshotView';

/** The world prefab owns its hierarchy; consumers use this component's interface. */
@_decorator.ccclass('BattleWorldView')
export class BattleWorldView extends Component {
    private bindings?: ViewNodes;
    private mapNode?: Node;
    private get ui(): ViewNodes { return this.bindings ??= new ViewNodes(this.node); }
    get board(): Node { return this.ui.path('BoardRoot'); }
    get tokens(): Node { return this.ui.path('BoardRoot/ZoneLayer/Tokens'); }
    get units(): Node { return this.ui.path('BoardRoot/ZoneLayer/Units'); }
    get aim(): Node { return this.ui.path('BoardRoot/ZoneLayer/AimGuide'); }
    get effects(): Node { return this.ui.path('BoardRoot/ZoneLayer/CombatEffects'); }
    get effectsGraphics(): Graphics { return this.ui.at('BoardRoot/ZoneLayer/CombatEffects', Graphics); }
    get camera(): Camera { return this.ui.at('WorldCamera', Camera); }
    slingshot(team: Team): SlingshotView { return this.ui.at(`BoardRoot/ActorLayer/${team === 0 ? 'Blue' : 'Red'}SlingshotEx`, SlingshotView); }
    get selectedHeroCarousel(): SelectedHeroCarouselView {
        const node = this.ui.path('BoardRoot/ActorLayer/BlueSlingshotEx/OperatingArea');
        return node.getComponent(SelectedHeroCarouselView) ?? node.addComponent(SelectedHeroCarouselView);
    }
    get redHeroDeck(): HeroDeckView {
        const slingshot = this.slingshot(1).node;
        const layer = slingshot.parent;
        if (!layer) throw new Error('RedSlingshotEx requires a parent ActorLayer');
        let node = layer.getChildByName('HeroDeck');
        if (!node) {
            node = slingshot.getChildByName('HeroDeck') ?? new Node('HeroDeck');
            if (node.parent !== layer) {
                node.removeFromParent();
                layer.addChild(node);
            }
            node.layer = slingshot.layer;
            node.setPosition(slingshot.position.x, slingshot.position.y, slingshot.position.z);
            node.setRotationFromEuler(0, 0, 0);
            node.setScale(1, 1, 1);
        }
        const transform = node.getComponent(UITransform) ?? node.addComponent(UITransform);
        transform.setContentSize(560, 220);
        return node.getComponent(HeroDeckView) ?? node.addComponent(HeroDeckView);
    }
    get mountedMap(): Node | undefined { return this.mapNode; }
    installMap(prefab: Prefab): Node {
        this.mapNode?.destroy();
        const map = instantiate(prefab);
        map.name = 'MapInstance';
        this.setLayer(map, this.board.layer);
        this.board.addChild(map);
        map.setSiblingIndex(0);
        map.setPosition(0, 0, 0);
        this.mapNode = map;
        return map;
    }
    private setLayer(node: Node, layer: number): void {
        node.layer = layer;
        for (const child of node.children) this.setLayer(child, layer);
    }
}
