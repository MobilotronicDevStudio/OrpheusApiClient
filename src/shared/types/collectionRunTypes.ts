import type { ApiResponse } from '../api/apiRequestRunner';
import type { OAuth2Token } from '../authentication/authCommon';
import type { ExecutionPlanStep } from '../models/api/executionPlan';

export type CollectionRunMode = 'serial' | 'parallel';

/** What a run takes from an execution plan; its settings arrive as the other run options. */
export interface PlanRunSelection {
    id: string;
    name: string;
    steps: ExecutionPlanStep[];
    variables: Record<string, unknown>;
}

export interface CollectionRunOptions {
    mode: CollectionRunMode;
    /**
     * Maximum number of concurrent requests in parallel mode.
     * Ignored in serial mode. Defaults to 5 if omitted.
     */
    concurrency?: number;
    stopOnFirstFailure?: boolean;
    /**
     * Names from the collection root down to a folder, to run just that subtree.
     * Omitted or empty runs the whole collection.
     *
     * @example ["Auth", "OAuth"]
     */
    folderPath?: string[];
    /**
     * How many times to repeat the selection. Defaults to 1.
     *
     * Ignored when {@link dataRows} is supplied; the row count decides instead,
     * since running a fixed data set a different number of times has no
     * meaningful interpretation.
     */
    iterations?: number;
    /**
     * Rows for a data-driven run: one iteration per row, with each row's keys
     * injected as request variables for that iteration.
     */
    dataRows?: Record<string, unknown>[];
    /**
     * Serial runs wait this long between sends; parallel runs start requests
     * at least this far apart.
     */
    delayMs?: number;
    /** Runs the plan's steps instead of the collection; {@link folderPath} is then ignored. */
    plan?: PlanRunSelection;
    /** Echoed in every progress event, so a caller with two runs going can tell them apart. */
    runId?: string;
    globals?: Record<string, unknown>;
    /**
     * Cookie jar contents to send with, and update during, the run.
     *
     * Serialized because the run executes in the main process while the jar
     * lives in the renderer.
     */
    cookies?: any[];
    /**
     * Set when the assistant has influence over this run: only these origins
     * may be reached, and a request to any other is blocked. The run happens
     * in the main process, where the user can't be asked mid-run.
     */
    egress?: {
        allowedOrigins: string[];
        /** Every secret the app holds, to name what a blocked request carried. */
        secrets: { name: string; value: string }[];
    };
}

/**
 * How many times a run goes over its selection: one per data row when
 * there is a data set, else the iteration count, at least one.
 */
export function iterationCount(options: Pick<CollectionRunOptions, 'iterations' | 'dataRows'>): number {
    return options.dataRows?.length || Math.max(1, options.iterations ?? 1);
}

/**
 * A single request paired with its position in the collection folder tree.
 * Produced by flattening the recursive `ApiCollection` structure.
 */
export interface RequestEntry {
    index: number;
    requestName: string;
    /**
     * Folder path from root to the request's parent folder.
     * Empty array for root-level requests.
     *
     * @example ["Auth", "OAuth"]
     */
    folderPath: string[];
    /**
     * Live folder objects matching {@link folderPath}, outermost first.
     *
     * Carried alongside the names so auth inheritance can consult each folder's
     * configuration without re-walking the tree. Main-process only; this is not
     * part of anything that crosses IPC.
     */
    folders?: any[];
    /** Serialized request data (output of `ApiRequest.toJSON()`). */
    requestData: any;
    iteration?: number;
    dataRow?: Record<string, unknown>;
    /** Position of the plan step this entry came from. */
    stepIndex?: number;
    /** Which repeat of its step, from 1. */
    repeat?: number;
    /** Set when the entry can't run, as for a plan step whose request is gone. */
    skipReason?: string;
}

export interface RequestRunResult {
    index: number;
    requestName: string;
    folderPath: string[];
    response: ApiResponse;
    /** Wall-clock time spent on this request (resolve + scripts + HTTP). */
    durationMs: number;
    skipped: boolean;
    skipReason?: string;
    iteration?: number;
    stepIndex?: number;
    repeat?: number;
}

export interface CollectionRunResult {
    collectionName: string;
    mode: CollectionRunMode;
    totalRequests: number;
    /** Requests that returned a 2xx status *and* passed every assertion. */
    passed: number;
    /** Requests that returned a non-2xx status, threw, or failed an assertion. */
    failed: number;
    skipped: number;
    totalDurationMs: number;
    results: RequestRunResult[];
    iterations?: number;
    /** Folder the run was scoped to, when it was not the whole collection. */
    folderPath?: string[];
    planId?: string;
    planName?: string;
    /**
     * The jar contents after the run, including anything the responses set.
     * The renderer adopts these so a login inside a run carries forward.
     */
    cookies?: any[];
    /**
     * Final contents of each variable scope a script wrote to during the run.
     *
     * The run works on copies in the main process, so without this a token an
     * `orpheus.environment.set()` stored mid-run would vanish when it ended.
     * Scopes nobody wrote to are absent, so an ordinary run rewrites nothing.
     */
    variableChanges?: {
        environment?: Record<string, unknown>;
        collection?: Record<string, unknown>;
        globals?: Record<string, unknown>;
        secrets?: Partial<Record<string, string[]>>;
    };
    /**
     * OAuth tokens obtained during the run, by the stored settings of the
     * configuration they belong to (`oauthConfigKey`). The run works on a
     * copy of the collection, so the renderer applies these to its own
     * configurations and saves them; otherwise every run would sign in again.
     */
    oauthTokens?: { configKey: string; token: OAuth2Token }[];
}

export interface CollectionRunProgress {
    runId?: string;
    completedIndex: number;
    stepIndex?: number;
    repeat?: number;
    requestName: string;
    success: boolean;
    /** HTTP status code (0 if the request was skipped or errored before sending). */
    status: number;
    durationMs: number;
    folderPath: string[];
    iteration: number;
    /** HTTP status text, or why nothing came back. */
    statusText: string;
    error?: string;
    tests: { name: string; passed: boolean; error?: string }[];
    skipReason?: string;
    progress: {
        completed: number;
        total: number;
        passed: number;
        failed: number;
        skipped: number;
    };
}
