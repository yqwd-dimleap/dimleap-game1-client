import { director, Director, isValid, Node } from 'cc';
import type { ResourceScope } from '../../core/ResourceScope';

export interface MatchOverlayLease {
    release(): void;
}

interface HeldOverlay {
    node: Node;
    resources: ResourceScope;
}

/**
 * Keeps the lobby MatchView alive across the main -> battle scene swap.
 * The battle scene dismisses it only after its own first rendered frame, so
 * the scene clear color can never become visible between the two scenes.
 */
export class MatchOverlayHandoff {
    private static held?: HeldOverlay;

    static hold(node: Node, resources: ResourceScope): MatchOverlayLease {
        this.release();
        const entry: HeldOverlay = { node, resources };
        this.held = entry;
        return { release: () => this.release(entry) };
    }

    static release(entry = this.held): void {
        if (!entry || this.held !== entry) return;
        this.held = undefined;
        if (isValid(entry.node, true)) entry.node.destroy();
        entry.resources.dispose();
    }

    static async dismissAfterSceneRender(): Promise<void> {
        const entry = this.held;
        if (!entry) return;
        await new Promise<void>(resolve => director.once(Director.EVENT_AFTER_DRAW, resolve));
        this.release(entry);
    }
}
