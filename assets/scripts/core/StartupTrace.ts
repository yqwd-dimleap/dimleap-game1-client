function bootEpoch(): number {
    const scope = globalThis as typeof globalThis & {
        __FZ_BOOT_EPOCH_MS?: number;
        GameGlobal?: { __FZ_BOOT_EPOCH_MS?: number };
    };
    const epoch = scope.__FZ_BOOT_EPOCH_MS ?? scope.GameGlobal?.__FZ_BOOT_EPOCH_MS;
    return typeof epoch === 'number' && Number.isFinite(epoch) ? epoch : Date.now();
}

const started = bootEpoch();
const marks: Record<string, number> = {};

function elapsedMs(): number {
    return Math.round(Date.now() - started);
}

/** Production-visible timings relative to the first executable game.js statement. */
export class StartupTrace {
    static mark(stage: string): void {
        const elapsed = elapsedMs();
        if (!(stage in marks)) marks[stage] = elapsed;
        console.log(`[StartupTiming] ${stage} ${elapsed}ms`);
    }
    static event(stage: string, detail = ''): void {
        console.log(`[StartupTiming] ${stage} ${elapsedMs()}ms${detail ? ` | ${detail}` : ''}`);
    }
    static snapshot(): { elapsedMs: number; marks: Record<string, number> } {
        return { elapsedMs: elapsedMs(), marks: { ...marks } };
    }
}
