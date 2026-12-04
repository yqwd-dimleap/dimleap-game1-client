import { _decorator, Button, isValid, Label, Node, Sprite, SpriteFrame, tween, Tween } from 'cc';
import { AudioService } from '../../audio/AudioService';
import { GameTables } from '../../model/config/GameTables';
import type { CloudWheelDraw, CloudWheelDrawMode, CloudWheelState } from '../../net/CloudTypes';
import { UIBase } from '../UIBase';
import { ToastService } from '../common/ToastService';

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SLOT_ANGLE = 360 / 8;
const SPIN_ACCELERATE_SECONDS = .9;
const SPIN_CRUISE_SECONDS = 1.4;
const SPIN_DECELERATE_SECONDS = 2.7;
const SPIN_ACCELERATE_DISTANCE = .1154;
const SPIN_CRUISE_DISTANCE = .5385;
const PAID_COST = 200;
const PITY_LIMIT = 5;

export interface WheelGameViewActions {
    load(): Promise<CloudWheelState>;
    draw(mode: CloudWheelDrawMode, requestId: string, chargedCoins: number): Promise<CloudWheelDraw>;
    showAd(): Promise<boolean>;
    supportsAd: boolean;
    loadItemIcon(itemId: number): Promise<SpriteFrame>;
    coins(): number;
}

interface PendingRequest {
    mode: CloudWheelDrawMode;
    id: string;
}

function errorMessage(error: unknown): string {
    return error instanceof Error && error.message ? error.message : '请求失败，请重试';
}

function midnightDelay(now = Date.now()): number {
    const chinaNow = now + SHANGHAI_OFFSET_MS;
    return (Math.floor(chinaNow / DAY_MS) + 1) * DAY_MS - chinaNow + 1_000;
}

function requestId(kind: string): string {
    return `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function randomStopOffset(random: () => number): number {
    const edge = 1e-6;
    const unit = Math.max(edge, Math.min(1 - edge, random()));
    return (unit - 0.5) * SLOT_ANGLE;
}

@_decorator.ccclass('WheelGameView')
export class WheelGameView extends UIBase {
    private actions?: WheelGameViewActions;
    private state?: CloudWheelState;
    private wheel?: Node;
    private itemNodes: Node[] = [];
    private closeButton?: Button;
    private lotteryButton?: Button;
    private freeButton?: Button;
    private leftTimes?: Label;
    private busy = false;
    private revision = 0;
    private freeAdCompleted = false;
    private supportsAd = false;
    private pendingRequest?: PendingRequest;
    private midnightTimer?: ReturnType<typeof setTimeout>;

    initialize(close: () => void, actions: WheelGameViewActions): void {
        this.bindUI();
        this.actions = actions;
        this.supportsAd = actions.supportsAd;
        this.wheel = this.ui.path('wheel_node/wheel_bg');
        this.itemNodes = Array.from({ length: 8 }, (_, index) =>
            this.ui.path(`wheel_node/wheel_bg/item_node_${index + 1}`));
        this.hideItems();
        this.closeButton = this.ui.at('wheel_node/btn_close', Button);
        this.lotteryButton = this.ui.at('wheel_node/btn_lottery', Button);
        this.freeButton = this.ui.at('wheel_node/btn_free', Button);
        this.freeButton.node.active = this.supportsAd;
        this.leftTimes = this.ui.at('wheel_node/wheel_point/left_times', Label);
        this.leftTimes.string = String(PITY_LIMIT);
        this.click('wheel_node/btn_close', () => { if (!this.busy) close(); });
        this.click('wheel_node/btn_lottery', () => { void this.draw('paid'); });
        this.click('wheel_node/btn_free', () => { void this.draw('free'); });
        this.scheduleMidnightReset();
        void this.refresh();
    }

    private async refresh(): Promise<void> {
        const revision = ++this.revision;
        this.setBusy(true);
        try {
            const state = await this.actions!.load();
            if (!isValid(this, true) || revision !== this.revision) return;
            this.state = state;
            await this.render(state, revision);
        } catch (error) {
            if (isValid(this, true) && revision === this.revision)
                ToastService.show(`转盘状态加载失败：${errorMessage(error)}`);
        } finally {
            if (isValid(this, true) && revision === this.revision) this.setBusy(false);
        }
    }

    private async render(state: CloudWheelState, revision = this.revision): Promise<void> {
        if (!Number.isSafeInteger(state.groupId) || state.groupId <= 0) throw new Error('转盘组数据无效');
        if (!Number.isSafeInteger(state.leftTimes) || state.leftTimes < 1 || state.leftTimes > PITY_LIMIT)
            throw new Error('转盘保底次数无效');
        const group = GameTables.current.wheelGroup(state.groupId);
        this.state = state;
        this.leftTimes!.string = String(state.leftTimes);
        this.hideItems();
        const entries = await Promise.all(group.slots.map(async item => {
            const root = this.itemNodes[item.slot - 1];
            if (!root) throw new Error(`item_node_${item.slot} 不存在`);
            const icon = root.getChildByName('item_id')?.getComponent(Sprite);
            const name = root.getChildByPath('item_descri/item_name')?.getComponent(Label);
            const amount = root.getChildByPath('item_descri/item_num')?.getComponent(Label);
            if (!icon || !name || !amount) throw new Error(`item_node_${item.slot} 缺少显示节点`);
            const frame = await this.actions!.loadItemIcon(item.itemId);
            return { item, root, icon, name, amount, frame };
        }));
        if (!isValid(this, true) || revision !== this.revision ||
            this.state?.groupId !== state.groupId) return;
        for (const { item, root, icon, name, amount, frame } of entries) {
            if (!isValid(root, true) || !isValid(icon, true)) continue;
            name.string = item.itemName;
            amount.string = `x${item.itemNum}`;
            icon.spriteFrame = frame;
            root.active = true;
        }
    }

    private async draw(mode: CloudWheelDrawMode): Promise<void> {
        if (this.busy || !this.actions || !this.state) return;
        if (mode === 'paid' && this.currentCoins() < PAID_COST) {
            ToastService.show(`金币不足，需要 ${PAID_COST} 金币`);
            return;
        }
        this.setBusy(true);
        try {
            if (mode === 'free' && !this.freeAdCompleted) {
                const completed = await this.actions.showAd();
                if (!completed) {
                    ToastService.show('需完整观看广告才能免费抽奖');
                    return;
                }
                this.freeAdCompleted = true;
            }
            const pending = this.pendingRequest?.mode === mode
                ? this.pendingRequest
                : this.pendingRequest = { mode, id: requestId(mode) };
            const result = await this.actions.draw(mode, pending.id, mode === 'paid' ? PAID_COST : 0);
            if (!isValid(this, true)) return;
            this.pendingRequest = undefined;
            this.freeAdCompleted = false;
            const previousGroupId = this.state.groupId;
            await this.spinTo(result.reward.slot);
            if (!isValid(this, true)) return;
            const state = Object.assign({}, this.state, {
                date: result.date,
                groupId: result.groupId,
                groupName: result.groupName,
                leftTimes: result.leftTimes,
                freeAvailable: result.freeAvailable,
                nextResetAt: result.nextResetAt,
            });
            if (state.groupId !== previousGroupId) {
                // A first prize refreshes the pool immediately; reset the wheel before
                // swapping its item icons so the next pool does not inherit the old angle.
                this.wheel!.angle = 0;
                await this.render(state, this.revision);
            } else {
                this.renderState(state);
            }
            ToastService.show(`获得 ${result.reward.itemName} ×${result.reward.itemNum}`);
        } catch (error) {
            if (!isValid(this, true)) return;
            const status = (error as { statusCode?: unknown })?.statusCode;
            if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429)
                this.pendingRequest = undefined;
            ToastService.show(errorMessage(error));
            void this.refresh();
        } finally {
            if (isValid(this, true)) this.setBusy(false);
        }
    }

    private spinTo(slot: number): Promise<void> {
        const wheel = this.wheel!;
        AudioService.play('wheelSpin', .72, 0);
        Tween.stopAllByTarget(wheel);
        const desired = (Math.max(1, Math.min(8, slot)) - 1) * SLOT_ANGLE + randomStopOffset(Math.random);
        const start = wheel.angle;
        let final = desired;
        // Use whole clockwise turns before easing into the configured slot.
        while (start - final < 8 * 360) final -= 360;
        const total = start - final;
        const accelerateEnd = start - total * SPIN_ACCELERATE_DISTANCE;
        const cruiseEnd = start - total * (SPIN_ACCELERATE_DISTANCE + SPIN_CRUISE_DISTANCE);
        return new Promise(resolve => {
            tween(wheel)
                .to(SPIN_ACCELERATE_SECONDS, { angle: accelerateEnd }, { easing: 'cubicIn' })
                .to(SPIN_CRUISE_SECONDS, { angle: cruiseEnd }, { easing: 'linear' })
                .to(SPIN_DECELERATE_SECONDS, { angle: final }, { easing: 'cubicOut' })
                .call(() => {
                    if (isValid(wheel, true)) wheel.angle = final;
                    resolve();
                })
                .start();
        });
    }

    private renderState(state: CloudWheelState): void {
        this.state = state;
        this.leftTimes!.string = String(state.leftTimes);
        this.freeButton!.node.active = this.supportsAd;
        this.freeButton!.interactable = this.supportsAd && !this.busy;
    }

    private setBusy(busy: boolean): void {
        this.busy = busy;
        if (this.closeButton) this.closeButton.interactable = !busy;
        if (this.lotteryButton) this.lotteryButton.interactable = !busy;
        if (this.freeButton) this.freeButton.interactable = !busy && this.supportsAd;
    }

    private currentCoins(): number {
        return this.actions!.coins();
    }

    private hideItems(): void {
        for (const node of this.itemNodes) node.active = false;
    }

    private scheduleMidnightReset(): void {
        this.midnightTimer = setTimeout(() => {
            if (!isValid(this, true)) return;
            if (this.wheel) this.wheel.angle = 0;
            this.scheduleMidnightReset();
            void this.refresh();
        }, midnightDelay());
    }

    onDestroy(): void {
        this.revision++;
        if (this.midnightTimer !== undefined) clearTimeout(this.midnightTimer);
        this.midnightTimer = undefined;
        if (this.wheel && isValid(this.wheel, true)) Tween.stopAllByTarget(this.wheel);
        this.actions = undefined;
        super.onDestroy();
    }
}
