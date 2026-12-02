import { _decorator, Button, isValid } from 'cc';
import { UIBase } from '../UIBase';
import type { CloudSidebarClaim, CloudSidebarState } from '../../net/CloudTypes';
import { ToastService } from '../common/ToastService';

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SidebarViewActions {
    load(): Promise<CloudSidebarState>;
    enter(): Promise<CloudSidebarState>;
    claim(): Promise<CloudSidebarClaim>;
}

function errorMessage(error: unknown): string {
    return error instanceof Error && error.message ? error.message : '请求失败，请重试';
}

function midnightDelay(now = Date.now()): number {
    const chinaNow = now + SHANGHAI_OFFSET_MS;
    return (Math.floor(chinaNow / DAY_MS) + 1) * DAY_MS - chinaNow + 1_000;
}

@_decorator.ccclass('SidebarView')
export class SidebarView extends UIBase {
    private actions?: SidebarViewActions;
    private closeView?: () => void;
    private state?: CloudSidebarState;
    private enterButton?: Button;
    private getButton?: Button;
    private noButton?: Button;
    private busy = false;
    private revision = 0;
    private midnightTimer?: ReturnType<typeof setTimeout>;

    initialize(close: () => void, actions: SidebarViewActions): void {
        this.bindUI();
        this.actions = actions;
        this.closeView = close;
        this.enterButton = this.ui.at('bg/btn_enter', Button);
        this.getButton = this.ui.at('bg/btn_get', Button);
        this.noButton = this.ui.at('bg/btn_no', Button);
        this.noButton.interactable = false;
        this.click('bg/btn_close', close);
        this.click('bg/btn_enter', () => { void this.enter(); });
        this.click('bg/btn_get', () => { void this.claim(); });
        this.renderState({ date: '', state: 'enter', entered: false, claimed: false, rewardCoins: 200 });
        this.scheduleMidnightReset();
        void this.refresh();
    }

    private async refresh(): Promise<void> {
        const revision = ++this.revision;
        try {
            const state = await this.actions!.load();
            if (isValid(this, true) && revision === this.revision) this.renderState(state);
        } catch (error) {
            if (isValid(this, true) && revision === this.revision) ToastService.show(`侧边栏状态加载失败：${errorMessage(error)}`);
        }
    }

    private async enter(): Promise<void> {
        if (this.busy || !this.actions) return;
        const actions = this.actions;
        const close = this.closeView;
        this.busy = true;
        this.enterButton!.interactable = false;
        // Dismiss the panel immediately; entering the sidebar can keep the
        // platform navigation open until the player returns.
        close?.();
        try {
            const state = await actions.enter();
            if (!isValid(this, true)) return;
            this.renderState(state);
        } catch (error) {
            if (isValid(this, true) && this.state) this.renderState(this.state);
            ToastService.show(errorMessage(error));
        } finally {
            this.busy = false;
            if (isValid(this, true)) this.enterButton!.interactable = this.state?.state === 'enter';
        }
    }

    private async claim(): Promise<void> {
        if (this.busy || !this.actions) return;
        this.busy = true;
        this.getButton!.interactable = false;
        try {
            const result = await this.actions.claim();
            if (!isValid(this, true)) return;
            this.renderState(result);
            ToastService.show(result.duplicate ? '今日侧边栏奖励已领取' : `领取成功，金币 +${result.rewardCoins}`);
        } catch (error) {
            if (isValid(this, true) && this.state) this.renderState(this.state);
            if (isValid(this, true)) ToastService.show(errorMessage(error));
        } finally {
            this.busy = false;
            if (isValid(this, true)) this.getButton!.interactable = this.state?.state === 'get';
        }
    }

    private renderState(state: CloudSidebarState): void {
        this.state = state;
        const current = state.state;
        this.enterButton!.node.active = current === 'enter';
        this.getButton!.node.active = current === 'get';
        this.noButton!.node.active = current === 'no';
        this.enterButton!.interactable = current === 'enter' && !this.busy;
        this.getButton!.interactable = current === 'get' && !this.busy;
        this.noButton!.interactable = false;
    }

    private scheduleMidnightReset(): void {
        this.midnightTimer = setTimeout(() => {
            if (!isValid(this, true)) return;
            this.state = { date: '', state: 'enter', entered: false, claimed: false, rewardCoins: this.state?.rewardCoins ?? 200 };
            this.renderState(this.state);
            this.scheduleMidnightReset();
            void this.refresh();
        }, midnightDelay());
    }

    onDestroy(): void {
        this.revision++;
        if (this.midnightTimer !== undefined) clearTimeout(this.midnightTimer);
        this.midnightTimer = undefined;
        this.actions = undefined;
        this.closeView = undefined;
        super.onDestroy();
    }
}
