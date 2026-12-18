import { GM_VISIBLE } from './Gm';

export interface TutorialStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

/** Server-authoritative onboarding state; localStorage only keeps the local GM override. */
export class TutorialStateStore {
    private readonly forceKey = 'runestone.tutorial.force.v1';
    private serverCompleted = false;
    constructor(private storage: TutorialStorage) {}

    /** Applies tutorialCompleted from /player/bootstrap or the completion response. */
    applyServer(completed: boolean): void {
        this.serverCompleted = completed === true;
    }

    completed(): boolean {
        return this.serverCompleted;
    }

    needsTutorial(): boolean {
        return this.forceForTesting() || !this.completed();
    }

    forceForTesting(): boolean {
        if (!GM_VISIBLE) return false;
        try {
            return this.storage.getItem(this.forceKey) === '1';
        } catch {
            return false;
        }
    }

    setForceForTesting(enabled: boolean): void {
        if (!GM_VISIBLE) return;
        try {
            if (enabled) this.storage.setItem(this.forceKey, '1');
            else this.storage.removeItem(this.forceKey);
        } catch (error) {
            console.warn('[Tutorial] test switch write failed', error);
        }
    }

    /** Debug-only: replay in the current session; the next bootstrap restores the server value. */
    reset(): void {
        this.serverCompleted = false;
    }
}
