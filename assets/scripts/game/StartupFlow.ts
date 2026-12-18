export interface StartupProgress { progress: number; message: string }
export const HOME_READY_EVENT = 'rune:home-ready';
export const BATTLE_READY_EVENT = 'rune:battle-ready';
export const LOBBY_VISIBLE_EVENT = 'rune:lobby-visible';
export interface StartupPorts {
    initialize(): Promise<void>;
    checkVersion(): Promise<void>;
    preloadBootBundles(report: (state: StartupProgress) => void): Promise<void>;
    prepareSession(): Promise<void>;
    prepareTutorial(report: (state: StartupProgress) => void): Promise<void>;
    enterHome(report: (state: StartupProgress) => void): Promise<void>;
}

/** Startup gate: overlap independent bootstrap work, then enter the first scene. */
export class StartupFlow {
    private pending?: Promise<void>;
    private attempt = 0;
    constructor(private ports: StartupPorts) {}
    run(report: (state: StartupProgress) => void): Promise<void> {
        if (this.pending) return this.pending;
        const attempt = ++this.attempt;
        let active = true, highest = 0;
        const progress = (value: number, message: string): void => {
            if (!active || attempt !== this.attempt) return;
            highest = Math.max(highest, Math.max(0, Math.min(1, value)));
            report({ progress: highest, message });
        };
        this.pending = Promise.resolve().then(async () => {
            progress(0, '读取启动配置');
            await this.ports.initialize();
            progress(0.08, '检查客户端版本');
            await this.ports.checkVersion();
            progress(0.10, '预加载启动资源');
            progress(0.18, '准备游戏会话与新手资源');
            await Promise.all([
                this.ports.preloadBootBundles(state => {
                    progress(0.10 + 0.08 * state.progress, state.message);
                }),
                this.ports.prepareSession().then(async () => {
                    progress(0.18, '游戏会话已就绪');
                    await this.ports.prepareTutorial(state => {
                        progress(0.18 + 0.36 * state.progress, state.message);
                    });
                }),
            ]);
            progress(0.54, '进入游戏');
            await this.ports.enterHome(state => progress(0.54 + 0.44 * state.progress, state.message));
            progress(0.98, '准备显示界面');
        }).then(() => { active = false; this.pending = undefined; }, error => {
            active = false; this.pending = undefined; throw error;
        });
        return this.pending;
    }
}
