import { reactive } from 'vue';
import type { ExplorationProgress, ExplorationResult } from '@shared/types/explorationTypes';

export type ExplorationStatus = 'idle' | 'running' | 'done' | 'failed';

/** A suite's latest exploration from its tab: live counters while it runs, then what it found. */
export class ExplorationResults {
    //#region private
    private readonly state = reactive({
        status: 'idle' as ExplorationStatus,
        replayOnly: false,
        stopping: false,
        startedAt: 0,
        progress: null as ExplorationProgress | null,
        result: null as ExplorationResult | null,
        error: '',
    });
    //#endregion

    //#region public
    public get status(): ExplorationStatus { return this.state.status; }
    public get started(): boolean { return this.state.status !== 'idle'; }
    public get running(): boolean { return this.state.status === 'running'; }
    public get replayOnly(): boolean { return this.state.replayOnly; }
    public get stopping(): boolean { return this.state.stopping; }
    public get progress(): ExplorationProgress | null { return this.state.progress; }
    public get result(): ExplorationResult | null { return this.state.result; }
    public get error(): string { return this.state.error; }

    /** Requests a second the last finished exploration managed, for estimating the next one. */
    public get lastRate(): number | null {
        const result = this.state.result;
        return result && result.calls > 0 && result.durationMs > 0 ? result.calls / result.durationMs * 1000 : null;
    }

    /** Requests a second so far, or null before there is anything to go by. */
    public callsPerSecond(now = Date.now()): number | null {
        const calls = this.state.progress?.calls ?? 0;
        const seconds = (now - this.state.startedAt) / 1000;
        return calls > 0 && seconds > 0 ? calls / seconds : null;
    }

    /** Roughly how long exploring the rest of the budget takes at the rate so far. */
    public remainingMs(now = Date.now()): number | null {
        const progress = this.state.progress;
        const rate = this.callsPerSecond(now);
        if (!progress || !rate || progress.phase !== 'exploring') return null;
        return Math.max(0, progress.budget - progress.calls) / rate * 1000;
    }

    public begin(replayOnly: boolean, now = Date.now()): void {
        Object.assign(this.state, { status: 'running', replayOnly, stopping: false, startedAt: now, progress: null, result: null, error: '' });
    }

    public update(progress: ExplorationProgress): void {
        if (this.state.status === 'running') this.state.progress = progress;
    }

    public markStopping(): void {
        if (this.state.status === 'running') this.state.stopping = true;
    }

    public end(result: ExplorationResult): void {
        Object.assign(this.state, { status: 'done', stopping: false, result });
    }

    public fail(message: string): void {
        Object.assign(this.state, { status: 'failed', stopping: false, error: message });
    }
    //#endregion
}
