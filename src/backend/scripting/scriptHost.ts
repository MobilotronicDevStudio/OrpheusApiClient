/**
 * Runs scripts on a small pool of worker threads.
 *
 * QuickJS runs synchronously and only checks its deadline between operations,
 * so a script inside a slow built-in can hold its thread well past the limit.
 * On a worker that thread is not the app's: the host gives each script a hard
 * deadline, and a worker that misses it is terminated and replaced.
 */

import { Worker } from 'node:worker_threads';
import { SCRIPT_STOPPED_MESSAGE, SCRIPT_TIMEOUT_MS } from '../../shared/scripting/scriptRunner';
import type { ScriptExecutor, ScriptJob, ScriptJobResult, ScriptSyntaxChecker } from '../../shared/scripting/scriptContext';
import { VARIABLE_SCOPE_ORDER } from '../../shared/api/variableScopes';

/** Scripts that can run at once. Each worker's engine may use up to 256 MB. */
export const MAX_SCRIPT_WORKERS = 4;
/** Extra time the engine's own deadline gets before its worker is terminated. */
const HARD_DEADLINE_GRACE_MS = 2_000;

const ENGINE_STOPPED_MESSAGE = 'The script engine stopped unexpectedly.';
const HOST_CLOSED_MESSAGE = 'The script engine was shut down.';

export type ScriptWorkerRequest =
    | { id: number; kind: 'run'; job: ScriptJob }
    | { id: number; kind: 'syntax'; script: string };

/** A worker's answer, or the host's when the worker could not give one. */
export type ScriptWorkerResponse =
    | { id: number; kind: 'run'; result: ScriptJobResult }
    | { id: number; kind: 'syntax'; error: string | null }
    | { id: number; kind: 'failed'; message: string };

interface Task {
    request: ScriptWorkerRequest;
    settle(response: ScriptWorkerResponse): void;
}

interface Slot {
    worker: Worker;
    task?: Task;
    deadline?: ReturnType<typeof setTimeout>;
}

export interface ScriptHostOptions {
    maxWorkers?: number;
    /** How long a script may hold its worker before the worker is terminated. */
    hardDeadlineMs?: number;
}

export class ScriptHost implements ScriptExecutor, ScriptSyntaxChecker {
    //#region private
    private readonly slots = new Set<Slot>();
    private readonly idle: Slot[] = [];
    private readonly queue: Task[] = [];
    private readonly maxWorkers: number;
    private readonly hardDeadlineMs: number;
    private nextId = 1;
    private closed = false;

    private submit(request: DistributiveOmit<ScriptWorkerRequest, 'id'>): Promise<ScriptWorkerResponse> {
        const id = this.nextId++;
        return new Promise(settle => {
            const task: Task = { request: { ...request, id } as ScriptWorkerRequest, settle };
            if (this.closed) return settle({ id, kind: 'failed', message: HOST_CLOSED_MESSAGE });
            this.queue.push(task);
            this.pump();
        });
    }

    /** Hands queued tasks to idle workers, starting new ones up to the limit. */
    private pump(): void {
        while (this.queue.length && !this.closed) {
            const slot = this.idle.pop() ?? (this.slots.size < this.maxWorkers ? this.start() : undefined);
            if (!slot) return;
            const task = this.queue.shift()!;
            slot.task = task;
            slot.deadline = setTimeout(() => void this.retire(slot, SCRIPT_STOPPED_MESSAGE), this.hardDeadlineMs);
            slot.worker.postMessage(task.request);
        }
    }

    private start(): Slot {
        const slot: Slot = { worker: this.spawn() };
        this.slots.add(slot);
        slot.worker.on('message', (response: ScriptWorkerResponse) => {
            const task = slot.task;
            if (!task || response.id !== task.request.id) return;
            clearTimeout(slot.deadline);
            slot.task = undefined;
            this.idle.push(slot);
            task.settle(response);
            this.pump();
        });
        slot.worker.on('error', () => void this.retire(slot, ENGINE_STOPPED_MESSAGE));
        slot.worker.on('exit', () => void this.retire(slot, ENGINE_STOPPED_MESSAGE));
        // An idle worker should not keep the process alive. This has to come after
        // the listeners, since adding a message listener refs the worker again.
        // While a script runs, its deadline timer keeps the process alive.
        slot.worker.unref();
        return slot;
    }

    /** Terminates a worker, fails the task it held, and lets a new worker take the queue. */
    private async retire(slot: Slot, message: string): Promise<void> {
        if (!this.slots.delete(slot)) return;
        const idleAt = this.idle.indexOf(slot);
        if (idleAt >= 0) this.idle.splice(idleAt, 1);
        clearTimeout(slot.deadline);
        const task = slot.task;
        slot.task = undefined;
        if (task) task.settle({ id: task.request.id, kind: 'failed', message });
        this.pump();
        await slot.worker.terminate();
    }
    //#endregion

    //#region constructor
    constructor(private readonly spawn: () => Worker, options: ScriptHostOptions = {}) {
        this.maxWorkers = options.maxWorkers ?? MAX_SCRIPT_WORKERS;
        this.hardDeadlineMs = options.hardDeadlineMs ?? SCRIPT_TIMEOUT_MS + HARD_DEADLINE_GRACE_MS;
    }
    //#endregion

    //#region public
    async run(job: ScriptJob): Promise<ScriptJobResult> {
        const response = await this.submit({ kind: 'run', job });
        if (response.kind === 'run') return response.result;
        const message = response.kind === 'failed' ? response.message : ENGINE_STOPPED_MESSAGE;
        return {
            result: { success: false, error: message, logs: [], tests: [] },
            request: job.request,
            writes: [],
        };
    }

    /** Compiles a script without running it. Null when it compiles, otherwise the error. */
    async checkSyntax(script: string): Promise<string | null> {
        const response = await this.submit({ kind: 'syntax', script });
        if (response.kind === 'syntax') return response.error;
        return response.kind === 'failed' ? response.message : ENGINE_STOPPED_MESSAGE;
    }

    /** Terminates every worker. Scripts still waiting or running fail. */
    async dispose(): Promise<void> {
        this.closed = true;
        for (const task of this.queue.splice(0)) task.settle({ id: task.request.id, kind: 'failed', message: HOST_CLOSED_MESSAGE });
        await Promise.all([...this.slots].map(slot => this.retire(slot, HOST_CLOSED_MESSAGE)));
    }
    //#endregion
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const SCOPE_NAMES = new Set<string>(VARIABLE_SCOPE_ORDER);

export function isScriptJob(value: unknown): value is ScriptJob {
    if (!isRecord(value) || typeof value.script !== 'string') return false;
    const { request, response, variables } = value;
    if (!isRecord(request) || typeof request.url !== 'string' || typeof request.method !== 'string') return false;
    if (!isRecord(request.headers) || !Object.values(request.headers).every(header => typeof header === 'string')) return false;
    if (request.body !== undefined && typeof request.body !== 'string') return false;
    if (response !== undefined && (!isRecord(response) || typeof response.status !== 'number')) return false;
    if (!isRecord(variables)) return false;
    return Object.entries(variables).every(([scope, items]) => SCOPE_NAMES.has(scope) && isRecord(items));
}
