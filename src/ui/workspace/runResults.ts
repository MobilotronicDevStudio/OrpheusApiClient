import { reactive } from 'vue';
import { RunReport } from '@shared/reporting/runReport';
import type { CollectionRunProgress, CollectionRunResult, RequestRunResult } from '@shared/types/collectionRunTypes';

export interface ResultRow {
    key: string;
    index: number;
    requestName: string;
    folderPath: string;
    status: number;
    success: boolean;
    skipped: boolean;
    durationMs: number;
    iteration: number;
    /** The plan step the row came from, from 0; absent outside a plan. */
    stepIndex?: number;
    repeat?: number;
    /** Set once the run finishes; rows streamed during the run have no detail yet. */
    detail?: RequestRunResult;
}

export interface RunCounts {
    completed: number;
    total: number;
    passed: number;
    failed: number;
    skipped: number;
}

export type ReportFormat = 'json' | 'html' | 'junit';

export interface ReportFile {
    fileName: string;
    content: string;
}

/**
 * What the collection runner shows of a run: rows that stream in while it
 * runs, replaced by the full result when it finishes so each row can expand
 * to its assertions and the report has something to export.
 */
export class RunResults {
    //#region private
    private readonly state = reactive({
        rows: [] as ResultRow[],
        counts: RunResults.noCounts(0),
        running: false,
        started: false,
        errored: false,
        totalDurationMs: 0,
        finished: null as CollectionRunResult | null,
    });

    private static noCounts(total: number): RunCounts {
        return { completed: 0, total, passed: 0, failed: 0, skipped: 0 };
    }

    private static rowOf(item: RequestRunResult): ResultRow {
        return {
            key: `r-${item.iteration ?? 0}-${item.index}`,
            index: item.index,
            requestName: item.requestName,
            folderPath: item.folderPath.join(' / '),
            status: item.response.status,
            success: item.response.success,
            skipped: item.skipped,
            durationMs: item.durationMs,
            iteration: item.iteration ?? 0,
            stepIndex: item.stepIndex,
            repeat: item.repeat,
            detail: item,
        };
    }
    //#endregion

    //#region public
    public get rows(): ResultRow[] { return this.state.rows; }

    public get counts(): RunCounts { return this.state.counts; }

    public get running(): boolean { return this.state.running; }

    public get started(): boolean { return this.state.started; }

    /** Whether the run stopped on an error instead of finishing. */
    public get errored(): boolean { return this.state.errored; }

    /** How long the finished run took; 0 until it finishes. */
    public get totalDurationMs(): number { return this.state.totalDurationMs; }

    /** The finished run, kept for row detail and report export. */
    public get finished(): CollectionRunResult | null { return this.state.finished; }

    public get percentage(): number {
        const { completed, total } = this.state.counts;
        return total === 0 ? 0 : Math.round((completed / total) * 100);
    }

    public get status(): 'default' | 'error' | 'success' {
        if (this.state.running) return 'default';
        if (this.state.errored) return 'error';
        return this.state.counts.failed > 0 ? 'error' : 'success';
    }

    /** Whether any row has detail worth expanding; false while the run is in flight. */
    public get hasDetail(): boolean {
        return this.state.rows.some(row => row.detail);
    }

    /** Clears everything, as when the dialog opens. */
    public reset(): void {
        this.state.rows = [];
        this.state.finished = null;
        this.state.counts = RunResults.noCounts(0);
        this.state.totalDurationMs = 0;
        this.state.running = false;
        this.state.started = false;
        this.state.errored = false;
    }

    public begin(totalRequests: number): void {
        this.reset();
        this.state.counts = RunResults.noCounts(totalRequests);
        this.state.running = true;
        this.state.started = true;
    }

    public add(progress: CollectionRunProgress): void {
        this.state.counts = { ...progress.progress };
        this.state.rows.push({
            key: `live-${progress.completedIndex}`,
            index: progress.completedIndex,
            requestName: progress.requestName,
            folderPath: '',
            status: progress.status,
            success: progress.success,
            skipped: false,
            durationMs: progress.durationMs,
            iteration: 0,
            stepIndex: progress.stepIndex,
            repeat: progress.repeat,
        });
    }

    /** Ends the run, swapping the streamed rows for the full result. */
    public end(result: CollectionRunResult): void {
        this.state.running = false;
        this.state.totalDurationMs = result.totalDurationMs;
        this.state.finished = result;
        this.state.rows = result.results.filter(Boolean).map(RunResults.rowOf);
        this.state.counts = {
            completed: result.results.length,
            total: result.totalRequests,
            passed: result.passed,
            failed: result.failed,
            skipped: result.skipped,
        };
    }

    public fail(): void {
        this.state.running = false;
        this.state.errored = true;
    }

    public static reportFile(run: CollectionRunResult, format: ReportFormat, now: Date): ReportFile {
        const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, '-');
        const name = run.planName !== undefined ? `${run.collectionName}-${run.planName}` : run.collectionName;
        const safeName = name.replace(/[^a-zA-Z0-9_\-. ]/g, '_');
        const report = new RunReport(run);
        const content = format === 'json'
            ? JSON.stringify(report.json(), null, 2)
            : format === 'junit' ? report.junit() : report.html();
        const extension = format === 'junit' ? 'xml' : format;
        return { fileName: `${safeName}-${stamp}.${extension}`, content };
    }

    public static formatDuration(ms: number): string {
        if (ms < 1000) return `${Math.round(ms)}ms`;
        return `${(ms / 1000).toFixed(2)}s`;
    }
    //#endregion
}
