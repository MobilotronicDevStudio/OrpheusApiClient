/**
 * Runs the requests of a collection, or of one of its execution plans,
 * either serially (with variable propagation) or concurrently (async with a
 * semaphore).
 *
 * HTTP requests are I/O-bound, so concurrent async execution provides the
 * same throughput as OS threads without separate worker scripts.
 */

import { ApiRequest } from '../../shared/models/api/apiRequest';
import { ApiEnvironment } from '../../shared/models/api/apiEnvironment';
import { ApiCollection, ApiCollectionFolder } from '../../shared/models/api/apiCollection';
import { ApiRequestRunner, type ApiResponse, type OutgoingRequest, type RunOptions } from '../../shared/api/apiRequestRunner';
import { Dictionary } from '../../shared/common/dictionary';
import { CookieJar } from '../../shared/api/cookieJar';
import { blockedMessage, inspectEgress } from '../../shared/assistant/egressGuard';
import { Sanitizer } from '../../shared/assistant/sanitizer';
import type { OAuth2TokenProvider } from '../../shared/api/oauth2';
import type { RequestExecutor } from '../../shared/api/requestExecutor';
import type { ScriptExecutor } from '../../shared/scripting/scriptContext';
import { CollectionTreeCommon, type RequestWithAncestry } from '../../shared/models/api/collectionTreeCommon';
import { ExecutionPlan } from '../../shared/models/api/executionPlan';
import { ExecutionPlanCommon, type ResolvedPlanStep } from '../../shared/models/api/executionPlanCommon';
import { RequestPacer } from './requestPacer';
import {
    iterationCount,
    type CollectionRunOptions,
    type CollectionRunResult,
    type RequestRunResult,
    type RequestEntry,
    type CollectionRunProgress,
} from '../../shared/types/collectionRunTypes';

const DEFAULT_CONCURRENCY = 5;
const MAX_CONCURRENCY = 20;

export type ProgressCallback = (progress: CollectionRunProgress) => void;

/**
 * What a run sends requests, runs scripts and gets OAuth tokens with. The app
 * and the command line each supply their own, so the runner itself needs
 * neither Electron nor a window.
 */
export interface RunEngine {
    requests: RequestExecutor;
    scripts: ScriptExecutor;
    oauth?: OAuth2TokenProvider;
    /** How a delay between requests is waited out; tests pass one that doesn't wait. */
    sleep?: (ms: number) => Promise<void>;
}

const MISSING_STEP_REASONS = {
    requestMissing: 'Request no longer exists',
    folderMissing: 'Folder no longer exists',
} as const;

/** Locates a folder by the names leading to it, collecting the folders above it. */
export function findFolder(
    collection: ApiCollection,
    folderPath: string[],
): { folder: ApiCollectionFolder; ancestry: ApiCollectionFolder[] } | null {
    const ancestry: ApiCollectionFolder[] = [];
    let candidates = collection.Folders;
    for (const name of folderPath) {
        const folder = candidates.find(f => f.Name === name);
        if (!folder) return null;
        ancestry.push(folder);
        candidates = folder.Folders;
    }
    // The folder itself is the run target, not part of its own ancestry.
    const folder = ancestry.pop();
    return folder ? { folder, ancestry } : null;
}

/**
 * The requests of a collection, or of one folder in it, in run order:
 * a container's own requests first, then each folder's, depth-first.
 * Each carries its folder ancestry, so inherited auth resolves.
 */
function flattenCollection(collection: ApiCollection, target?: ApiCollectionFolder, targetAncestry: ApiCollectionFolder[] = []): RequestEntry[] {
    // A folder-scoped run starts at that folder and ignores everything else,
    // but still needs the ancestry above it so inherited auth resolves.
    const items = target
        ? CollectionTreeCommon.requestsWithAncestry(target, [...targetAncestry, target])
        : CollectionTreeCommon.requestsWithAncestry(collection);
    return items.map((item, index) => entryFor(item, index));
}

function entryFor({ request, folders }: RequestWithAncestry, index: number): RequestEntry {
    return {
        index,
        requestName: request.Name || `Request ${index + 1}`,
        folderPath: folders.map(folder => folder.Name),
        folders,
        requestData: request.toJSON(),
    };
}

/**
 * A plan's steps in run order. A disabled step adds nothing, a step whose
 * target is gone one skipped entry, and a ready step its requests once per
 * repeat: a folder step repeats its whole sequence.
 */
function planEntries(resolved: ResolvedPlanStep[]): RequestEntry[] {
    const entries: RequestEntry[] = [];
    for (const step of resolved) {
        if (step.state === 'missing') {
            entries.push({
                index: entries.length,
                requestName: step.step.Name || (step.reason === 'requestMissing' ? 'Missing request' : 'Missing folder'),
                folderPath: [],
                requestData: null,
                stepIndex: step.stepIndex,
                skipReason: MISSING_STEP_REASONS[step.reason],
            });
        }
        if (step.state !== 'ready') continue;
        for (let repeat = 1; repeat <= step.step.Repeat; repeat++) {
            for (const item of step.items) {
                entries.push({ ...entryFor(item, entries.length), stepIndex: step.stepIndex, repeat });
            }
        }
    }
    return entries;
}

/**
 * Expands a single pass into the entries for every iteration.
 *
 * Indices stay unique across iterations so the parallel runner can keep writing
 * results positionally, and so progress reporting counts the whole run.
 */
function expandIterations(base: RequestEntry[], options: CollectionRunOptions): RequestEntry[] {
    const dataRows = options.dataRows;
    const count = iterationCount(options);
    if (count === 1 && !dataRows?.length) return base;

    const expanded: RequestEntry[] = [];
    for (let iteration = 0; iteration < count; iteration++) {
        for (const entry of base) {
            expanded.push({ ...entry, index: expanded.length, iteration, dataRow: dataRows?.[iteration] });
        }
    }
    return expanded;
}

class Semaphore {
    //#region private
    private readonly limit: number;
    private running = 0;
    private readonly waiting: (() => void)[] = [];
    //#endregion

    //#region constructor
    constructor(limit: number) {
        this.limit = limit;
    }
    //#endregion

    //#region public
    public acquire(): Promise<void> {
        if (this.running < this.limit) {
            this.running++;
            return Promise.resolve();
        }
        return new Promise<void>(resolve => {
            this.waiting.push(() => {
                this.running++;
                resolve();
            });
        });
    }

    public release(): void {
        this.running--;
        this.waiting.shift()?.();
    }
    //#endregion
}

interface CollectionRunInit {
    collection: ApiCollection;
    environment: ApiEnvironment | undefined;
    options: CollectionRunOptions;
    engine: RunEngine;
    onProgress?: ProgressCallback;
}

/**
 * One run of a collection: its requests in order, the variables, cookies
 * and egress check they share, and the running tally.
 */
class CollectionRun {
    //#region private
    private readonly collection: ApiCollection;
    private readonly environment: ApiEnvironment | undefined;
    private readonly options: CollectionRunOptions;
    private readonly engine: RunEngine;
    private readonly onProgress: ProgressCallback | undefined;
    private readonly runner: ApiRequestRunner;
    private readonly globals = new Dictionary<string, any>();
    private planVariables: Dictionary<string, any> | undefined;
    private target: ReturnType<typeof findFolder> = null;
    private entries: RequestEntry[] = [];
    private cookieJar!: CookieJar;
    private beforeSend: ((request: OutgoingRequest) => string | void) | undefined;
    private pacer!: RequestPacer;
    private readonly tally = { passed: 0, failed: 0, skipped: 0 };

    private initialize(): void {
        this.entries = expandIterations(this.baseEntries(), this.options);

        for (const [key, value] of Object.entries(this.options.globals ?? {})) this.globals.set(key, value);
        this.planVariables = this.planScope();
        this.cookieJar = CookieJar.fromObject({ Cookies: this.options.cookies ?? [] });
        this.beforeSend = this.egressCheck();
        this.pacer = new RequestPacer({ delayMs: this.options.delayMs ?? 0, sleep: this.engine.sleep });
    }

    private baseEntries(): RequestEntry[] {
        if (this.options.plan) {
            // Steps arrive over IPC as plain data, so they get the same checks as a saved plan.
            const steps = ExecutionPlan.fromObject({ Steps: this.options.plan.steps })?.Steps ?? [];
            return planEntries(ExecutionPlanCommon.resolve(this.collection, steps));
        }

        // A folder path that no longer resolves (renamed or deleted between
        // opening the dialog and starting) falls back to the whole collection
        // rather than silently running nothing.
        if (this.options.folderPath?.length) this.target = findFolder(this.collection, this.options.folderPath);
        return flattenCollection(this.collection, this.target?.folder, this.target?.ancestry);
    }

    /** A copy of the plan's variables for this run, so script writes never reach the plan. */
    private planScope(): Dictionary<string, any> | undefined {
        if (!this.options.plan) return undefined;
        const scope = new Dictionary<string, any>();
        for (const [key, value] of Object.entries(this.options.plan.variables)) scope.set(key, value);
        return scope;
    }

    private egressCheck(): ((request: OutgoingRequest) => string | void) | undefined {
        const egress = this.options.egress;
        if (!egress) return undefined;
        const allowed = new Set(egress.allowedOrigins);
        const sanitizer = new Sanitizer(egress.secrets);
        return request => {
            const inspection = inspectEgress(request, allowed, sanitizer);
            return inspection.known ? undefined : blockedMessage(inspection);
        };
    }

    /**
     * Runs the requests one after another. Variables a request's test script
     * set are carried to the requests after it, as in Postman.
     */
    private async runSerial(): Promise<RequestRunResult[]> {
        const results: RequestRunResult[] = [];
        const chainedVariables = new Dictionary<string, unknown>();
        let stopRequested = false;

        for (const entry of this.entries) {
            if (entry.skipReason) {
                results.push(this.skip(entry, entry.skipReason));
                continue;
            }
            if (stopRequested) {
                results.push(this.skip(entry, 'Stopped after previous failure'));
                continue;
            }

            await this.pacer.beforeSend();
            const request = ApiRequest.fromObject(entry.requestData);
            chainedVariables.forEach((key, value) => {
                if (!request.Variables.has(key)) request.Variables.set(key, value);
            });
            // A data row overrides chained values: it is the input the user
            // explicitly supplied for this iteration.
            this.applyDataRow(request, entry);

            const result = await this.send(entry, request);
            // Carried forward even when an assertion failed: the script still
            // ran, and later requests may depend on what it set.
            if (result.response.testScriptResult) {
                request.Variables.forEach((key, value) => chainedVariables.set(key, value));
            }
            results.push(result);
            if (!result.response.success && this.options.stopOnFirstFailure) stopRequested = true;
        }
        return results;
    }

    /**
     * Runs the requests at the same time, at most `concurrency` at once.
     * Variables do not carry between requests, since the order is not fixed.
     */
    private async runParallel(): Promise<RequestRunResult[]> {
        const results: RequestRunResult[] = new Array(this.entries.length);
        const semaphore = new Semaphore(Math.min(Math.max(this.options.concurrency ?? DEFAULT_CONCURRENCY, 1), MAX_CONCURRENCY));

        await Promise.all(this.entries.map(async entry => {
            if (entry.skipReason) {
                results[entry.index] = this.skip(entry, entry.skipReason);
                return;
            }
            await semaphore.acquire();
            try {
                await this.pacer.beforeStart();
                const request = ApiRequest.fromObject(entry.requestData);
                this.applyDataRow(request, entry);
                results[entry.index] = await this.send(entry, request);
            } finally {
                semaphore.release();
            }
        }));
        return results;
    }

    /**
     * Copies a data row's fields onto the request as request-scoped variables,
     * the highest precedence, so a row overrides the environment or collection.
     */
    private applyDataRow(request: ApiRequest, entry: RequestEntry): void {
        for (const [key, value] of Object.entries(entry.dataRow ?? {})) request.Variables.set(key, value);
    }

    private async send(entry: RequestEntry, request: ApiRequest): Promise<RequestRunResult> {
        const t0 = performance.now();
        const response = await this.runner.run(request, this.environment, this.runOptions(entry));
        const durationMs = performance.now() - t0;

        if (response.success) this.tally.passed++;
        else this.tally.failed++;
        this.report(entry, response, durationMs);

        return {
            index: entry.index,
            requestName: entry.requestName,
            folderPath: entry.folderPath,
            response,
            durationMs,
            skipped: false,
            iteration: entry.iteration,
            ...this.stepOf(entry),
        };
    }

    private stepOf(entry: RequestEntry): Pick<RequestRunResult, 'stepIndex' | 'repeat'> {
        return {
            ...(entry.stepIndex !== undefined ? { stepIndex: entry.stepIndex } : {}),
            ...(entry.repeat !== undefined ? { repeat: entry.repeat } : {}),
        };
    }

    private skip(entry: RequestEntry, skipReason: string): RequestRunResult {
        const response: ApiResponse = { success: false, status: 0, statusText: 'Skipped', headers: {} };
        this.tally.skipped++;
        this.report(entry, response, 0, skipReason);
        return {
            index: entry.index,
            requestName: entry.requestName,
            folderPath: entry.folderPath,
            response,
            durationMs: 0,
            skipped: true,
            skipReason,
            iteration: entry.iteration,
            ...this.stepOf(entry),
        };
    }

    /**
     * The per-request options. The folder ancestry travels with the entry so
     * inherited auth resolves against the request's real position in the tree.
     */
    private runOptions(entry: RequestEntry): RunOptions {
        return {
            collection: this.collection,
            folderPath: (entry.folders ?? []) as ApiCollectionFolder[],
            globals: this.globals,
            planVariables: this.planVariables,
            cookieJar: this.cookieJar,
            beforeSend: this.beforeSend,
            oauth: this.engine.oauth,
            secrets: this.options.egress?.secrets,
        };
    }

    private report(entry: RequestEntry, response: ApiResponse, durationMs: number, skipReason?: string): void {
        const { passed, failed, skipped } = this.tally;
        this.onProgress?.({
            ...(this.options.runId ? { runId: this.options.runId } : {}),
            completedIndex: entry.index,
            ...this.stepOf(entry),
            requestName: entry.requestName,
            success: response.success,
            status: response.status,
            durationMs,
            folderPath: entry.folderPath,
            iteration: entry.iteration ?? 0,
            statusText: response.statusText,
            error: response.error ?? response.testScriptResult?.error,
            tests: (response.testScriptResult?.tests ?? []).map(({ name, passed, error }) => ({ name, passed, error })),
            skipReason,
            progress: { completed: passed + failed + skipped, total: this.entries.length, passed, failed, skipped },
        });
    }

    private variableChanges(results: RequestRunResult[]): CollectionRunResult['variableChanges'] {
        const dirty = new Set(results.flatMap(r => r.response.dirtyScopes ?? []));
        if (!dirty.size) return undefined;

        const changes: NonNullable<CollectionRunResult['variableChanges']> = {};
        if (dirty.has('environment') && this.environment) changes.environment = { ...this.environment.Variables.items };
        if (dirty.has('collection')) changes.collection = { ...this.collection.Variables.items };
        if (dirty.has('globals')) changes.globals = { ...this.globals.items };

        const secrets: Partial<Record<string, string[]>> = {};
        for (const result of results) {
            for (const [scope, names] of Object.entries(result.response.secretVariables ?? {})) {
                // The plan scope lives only for the run; nothing of it is saved.
                if (scope === 'plan') continue;
                secrets[scope] = [...new Set([...(secrets[scope] ?? []), ...(names ?? [])])];
            }
        }
        if (Object.keys(secrets).length) changes.secrets = secrets;
        return changes;
    }

    private summary(results: RequestRunResult[], totalDurationMs: number): CollectionRunResult {
        return {
            collectionName: this.collection.Name,
            mode: this.options.mode,
            totalRequests: this.entries.length,
            passed: results.filter(r => !r.skipped && r.response.success).length,
            failed: results.filter(r => !r.skipped && !r.response.success).length,
            skipped: results.filter(r => r.skipped).length,
            totalDurationMs,
            results,
            iterations: iterationCount(this.options),
            folderPath: this.target ? this.options.folderPath : undefined,
            ...(this.options.plan ? { planId: this.options.plan.id, planName: this.options.plan.name } : {}),
            cookies: this.cookieJar.all(),
            variableChanges: this.variableChanges(results),
        };
    }
    //#endregion

    //#region constructor
    constructor(init: CollectionRunInit) {
        this.collection = init.collection;
        this.environment = init.environment;
        this.options = init.options;
        this.engine = init.engine;
        this.onProgress = init.onProgress;
        this.runner = new ApiRequestRunner(init.engine.requests, init.engine.scripts);
        this.initialize();
    }
    //#endregion

    //#region public
    public async run(): Promise<CollectionRunResult> {
        const t0 = performance.now();
        const results = this.options.mode === 'parallel' ? await this.runParallel() : await this.runSerial();
        return this.summary(results, performance.now() - t0);
    }
    //#endregion
}

export async function runCollection(
    collection: ApiCollection,
    environment: ApiEnvironment | undefined,
    options: CollectionRunOptions,
    engine: RunEngine,
    onProgress?: ProgressCallback,
): Promise<CollectionRunResult> {
    return new CollectionRun({ collection, environment, options, engine, onProgress }).run();
}
