/**
 * Sandboxed script runner for pre-request and test scripts.
 *
 * Scripts run in QuickJS, a separate JavaScript engine compiled to
 * WebAssembly. It shares no objects with the host, so a script cannot reach
 * Node, Electron, the DOM or the network by any route, prototype chains
 * included. The only way out is the `orpheus` helper, built inside the
 * sandbox by {@link SANDBOX_PRELUDE} on top of a few host functions that
 * exchange strings.
 *
 * Each run gets a fresh runtime with a memory cap and a deadline, so a
 * runaway script fails instead of freezing the app.
 */

import {
    newQuickJSWASMModuleFromVariant,
    newVariant,
    shouldInterruptAfterDeadline,
    type QuickJSContext,
    type QuickJSHandle,
    type QuickJSRuntime,
    type InterruptHandler,
    type QuickJSWASMModule,
} from 'quickjs-emscripten-core';
import type {
    ScriptExecutor,
    ScriptExploration,
    ScriptJob,
    ScriptJobResult,
    ScriptRequest,
    ScriptResponse,
    ScriptResult,
    ScriptTestResult,
    ScriptVariables,
    ScriptVariableWrite,
} from './scriptContext';
import { SANDBOX_PRELUDE } from './sandboxPrelude';
import { VARIABLE_SCOPE_ORDER, VariableScopes, type VariableScopeName, type VariableScopeSources } from '../api/variableScopes';
import { Dictionary } from '../common/dictionary';
import { ErrorCommon } from '../common/errorCommon';

export const SCRIPT_TIMEOUT_MS = 10_000;
export const SCRIPT_STOPPED_MESSAGE = `The script was stopped after ${SCRIPT_TIMEOUT_MS / 1000} seconds. Check it for an endless loop.`;
/**
 * Memory available to the engine; leaves room for large response bodies.
 *
 * QuickJS's own memory limit doesn't hold in this build: with a 64 MB limit,
 * scripts still grew to the engine's 2 GB maximum. The cap is set on the
 * WebAssembly memory instead, where the engine's malloc fails once it's
 * reached.
 */
const SCRIPT_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;
/** What the engine starts with, the same as its own default. */
const SCRIPT_INITIAL_MEMORY_BYTES = 16 * 1024 * 1024;
const WASM_PAGE_BYTES = 64 * 1024;
// QuickJS's own stack check. Above about 512 KB the host's stack overflows
// first, and that leaves the engine unusable; 256 KB still allows about
// 1,500 nested calls.
const SCRIPT_STACK_LIMIT_BYTES = 256 * 1024;

/** File name scripts are evaluated under, so errors can be traced to them. */
const SCRIPT_FILENAME = 'script.js';
// The user's code is wrapped in a function whose header takes one line, so
// that offset is subtracted when mapping an error back to the user's script.
const SCRIPT_PREAMBLE_LINES = 1;

/**
 * The QuickJS engine, loaded once and shared by every script. Its WebAssembly
 * is embedded in the bundle. Each load gets its own capped memory, since
 * WebAssembly memory never shrinks: dropping the engine is the only way to
 * give it back.
 */
class QuickJsEngine {
    //#region private
    private static loading: Promise<QuickJSWASMModule> | undefined;
    //#endregion

    //#region public
    public static load(): Promise<QuickJSWASMModule> {
        QuickJsEngine.loading ??= import('@jitl/quickjs-singlefile-mjs-release-sync')
            .then(variant => newQuickJSWASMModuleFromVariant(newVariant(variant.default, {
                wasmMemory: new WebAssembly.Memory({
                    initial: SCRIPT_INITIAL_MEMORY_BYTES / WASM_PAGE_BYTES,
                    maximum: SCRIPT_MEMORY_LIMIT_BYTES / WASM_PAGE_BYTES,
                }),
            })))
            .catch(error => {
                QuickJsEngine.reset();
                throw error;
            });
        return QuickJsEngine.loading;
    }

    /** Drops the engine, so the next script loads a fresh one. */
    public static reset(): void {
        QuickJsEngine.loading = undefined;
    }

    /**
     * Whether the engine's memory is close to the cap. The memory grows in
     * steps, so it can stop short of the cap without room for the next step.
     */
    public static isMemoryNearlyFull(module: QuickJSWASMModule): boolean {
        return module.getWasmMemory().buffer.byteLength >= SCRIPT_MEMORY_LIMIT_BYTES * 0.75;
    }

    public static newRuntime(module: QuickJSWASMModule, interruptHandler: InterruptHandler): QuickJSRuntime {
        return module.newRuntime({ maxStackSizeBytes: SCRIPT_STACK_LIMIT_BYTES, interruptHandler });
    }
    //#endregion
}

/** The user's script as the body of a function, so it can return and use `orpheus`. */
function wrapScript(script: string): string {
    return `(function (orpheus) { "use strict";
${script}
})`;
}

const SCOPE_API_NAMES: Record<VariableScopeName, string> = {
    request: 'orpheus.variables',
    plan: 'orpheus.planVariables',
    environment: 'orpheus.environment',
    collection: 'orpheus.collectionVariables',
    globals: 'orpheus.globals',
};

const MISSING_SCOPE_REASONS: Record<VariableScopeName, string> = {
    request: 'this run has no request variables',
    plan: 'this request is not running in an execution plan',
    environment: 'no environment is active',
    collection: 'this request is not part of a collection',
    globals: 'global variables are not available here',
};

function scopeName(value: unknown): VariableScopeName {
    const name = VARIABLE_SCOPE_ORDER.find(scope => scope === value);
    if (!name) throw new Error(`Unknown variable scope: ${String(value)}`);
    return name;
}

function encode(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    try {
        return JSON.stringify(value);
    } catch {
        return JSON.stringify(String(value));
    }
}

/**
 * Builds the host side of the bridge: plain functions over strings, which the
 * prelude wraps into `orpheus.environment.get()` and the rest.
 */
function createHostBridge(vm: QuickJSContext, scopes: VariableScopes, logs: string[]): QuickJSHandle {
    const host = vm.newObject();
    const define = (name: string, fn: (...args: unknown[]) => string | undefined | void) => {
        const handle = vm.newFunction(name, (...args) => {
            const result = fn(...args.map(arg => vm.dump(arg)));
            return typeof result === 'string' ? vm.newString(result) : vm.undefined;
        });
        vm.setProp(host, name, handle);
        handle.dispose();
    };

    define('get', (scope, name) => encode(scopes.getIn(scopeName(scope), String(name))));
    define('set', (scope, name, json, flag) => {
        const target = scopeName(scope);
        const variable = String(name);
        const landed = scopes.set(target, variable, json === undefined ? undefined : JSON.parse(String(json)));
        // Silently dropping the write would leave the user wondering where it went.
        if (!landed) logs.push(`${SCOPE_API_NAMES[target]}.set("${variable}") was ignored: ${MISSING_SCOPE_REASONS[target]}.`);
        else if (flag === 'secret') scopes.markSecret(target, variable);
    });
    define('unset', (scope, name) => {
        scopes.unset(scopeName(scope), String(name));
    });
    define('resolve', name => encode(scopes.get(String(name))));
    define('log', line => {
        logs.push(String(line));
    });
    return host;
}

class SandboxError {
    constructor(
        readonly message: string,
        readonly errorLine?: number,
        readonly errorColumn?: number,
    ) {}
}

const LOCATION = new RegExp(`${SCRIPT_FILENAME.replace('.', '\\.')}:(\\d+)(?::(\\d+))?`);

function describeSandboxError(vm: QuickJSContext, handle: QuickJSHandle, interrupted: boolean, memoryFull: boolean): SandboxError {
    if (interrupted) {
        return new SandboxError(SCRIPT_STOPPED_MESSAGE);
    }
    const error = vm.dump(handle) as { name?: string; message?: string; stack?: string } | undefined;
    // Without memory to build an error object the engine throws null.
    if (error == null && memoryFull) return new SandboxError('The script ran out of memory.');
    if (!error || typeof error !== 'object') return new SandboxError(String(error));

    const message = /out of memory/i.test(error.message ?? '')
        ? 'The script ran out of memory.'
        : error.message ?? String(error);
    const location = (error.stack ?? '').match(LOCATION);
    if (!location) return new SandboxError(message);
    const line = parseInt(location[1], 10) - SCRIPT_PREAMBLE_LINES;
    const column = location[2] ? parseInt(location[2], 10) : undefined;
    return new SandboxError(message, line > 0 ? line : 1, column && column > 0 ? column : undefined);
}

interface SandboxReport {
    request: Partial<ScriptRequest>;
    tests: ScriptTestResult[];
    model?: Record<string, unknown>;
}

interface SandboxRunOptions {
    module: QuickJSWASMModule;
    scopes: VariableScopes;
}

/**
 * One script in a fresh sandbox: its own runtime with a deadline, the
 * `orpheus` helper, and every handle it creates, disposed together.
 */
class SandboxRun {
    //#region private
    private readonly module: QuickJSWASMModule;
    private readonly scopes: VariableScopes;
    private readonly logs: string[] = [];
    private tests: ScriptTestResult[] = [];
    private model: Record<string, unknown> | undefined;
    private readonly handles: QuickJSHandle[] = [];
    private interrupted = false;
    private runtime!: QuickJSRuntime;
    private vm!: QuickJSContext;

    private initialize(): void {
        const deadline = shouldInterruptAfterDeadline(Date.now() + SCRIPT_TIMEOUT_MS);
        this.runtime = QuickJsEngine.newRuntime(this.module, rt => (this.interrupted = deadline(rt) === true));
        this.vm = this.runtime.newContext();
    }

    private keep(handle: QuickJSHandle): QuickJSHandle {
        this.handles.push(handle);
        return handle;
    }

    private unwrap(result: ReturnType<QuickJSContext['evalCode']>): QuickJSHandle {
        if (result.error) {
            const error = describeSandboxError(this.vm, result.error, this.interrupted, QuickJsEngine.isMemoryNearlyFull(this.module));
            result.error.dispose();
            throw error;
        }
        return this.keep(result.value);
    }

    /** Builds the `orpheus` helper, and the `finish()` that reports back. */
    private setUp(request: ScriptRequest, response: ScriptResponse | undefined, exploration: ScriptExploration | undefined): { orpheus: QuickJSHandle; finish: QuickJSHandle } {
        const vm = this.vm;
        const prelude = this.unwrap(vm.evalCode(SANDBOX_PRELUDE, 'prelude.js'));
        const host = this.keep(createHostBridge(vm, this.scopes, this.logs));
        const requestJson = this.keep(vm.newString(JSON.stringify(request)));
        const responseJson = response === undefined ? vm.undefined : this.keep(vm.newString(JSON.stringify(response)));
        const explorationJson = exploration === undefined ? vm.undefined : this.keep(vm.newString(JSON.stringify(exploration)));
        const setup = this.unwrap(vm.callFunction(prelude, vm.undefined, host, requestJson, responseJson, explorationJson));
        return { orpheus: this.keep(vm.getProp(setup, 'orpheus')), finish: this.keep(vm.getProp(setup, 'finish')) };
    }

    /**
     * Runs the user's script, settling a promise it returns and any other
     * queued jobs.
     */
    private async runUserScript(script: string, orpheus: QuickJSHandle): Promise<SandboxError | undefined> {
        try {
            const userFunction = this.unwrap(this.vm.evalCode(wrapScript(script), SCRIPT_FILENAME));
            const result = this.unwrap(this.vm.callFunction(userFunction, this.vm.undefined, orpheus));
            const settled = this.vm.typeof(result) === 'object' ? this.vm.resolvePromise(result) : undefined;
            const jobs = this.runtime.executePendingJobs();
            if (jobs.error) this.unwrap(jobs);
            if (settled) this.unwrap(await settled);
            return undefined;
        } catch (error) {
            if (!(error instanceof SandboxError)) throw error;
            return error;
        }
    }

    private readReport(finish: QuickJSHandle, request: ScriptRequest): void {
        const report = JSON.parse(this.vm.getString(this.unwrap(this.vm.callFunction(finish, this.vm.undefined)))) as SandboxReport;
        this.tests = report.tests;
        this.model = report.model;
        request.url = String(report.request.url ?? '');
        request.method = String(report.request.method ?? '');
        request.headers = report.request.headers ?? {};
        request.body = report.request.body;
    }

    private outcome(): ScriptResult {
        const failed = this.tests.filter(test => !test.passed);
        if (failed.length === 0) return { success: true, logs: this.logs, tests: this.tests };
        return {
            success: false,
            error: failed.length === 1
                ? `Test failed: ${failed[0].name}`
                : `${failed.length} of ${this.tests.length} tests failed`,
            logs: this.logs,
            tests: this.tests,
        };
    }
    //#endregion

    //#region constructor
    constructor(options: SandboxRunOptions) {
        this.module = options.module;
        this.scopes = options.scopes;
        this.initialize();
    }
    //#endregion

    //#region public
    /** The rules' model as the script left it, once it ran with an exploration. */
    public get exploredModel(): Record<string, unknown> | undefined {
        return this.model;
    }

    /** Runs a script. Its changes to `request` are copied back onto it. */
    public async execute(script: string, request: ScriptRequest, response: ScriptResponse | undefined, exploration?: ScriptExploration): Promise<ScriptResult> {
        try {
            const { orpheus, finish } = this.setUp(request, response, exploration);
            const caught = await this.runUserScript(script, orpheus);
            // Results are read even after an error, so tests that already ran
            // still count and changes made to the request before it are kept.
            this.readReport(finish, request);
            return caught ? this.fail(caught) : this.outcome();
        } catch (error) {
            if (error instanceof SandboxError) return this.fail(error);
            // A failure outside the script's own code means the engine itself
            // broke. Load a fresh one for the next script.
            QuickJsEngine.reset();
            return this.fail(new SandboxError(ErrorCommon.messageOf(error)));
        }
    }

    public fail(error: SandboxError): ScriptResult {
        return failedResult(error, this.logs, this.tests);
    }

    /**
     * Disposes the sandbox. The engine keeps memory it grew into, so it is
     * dropped when nearly full, and the app gets that memory back.
     */
    public dispose(): void {
        try {
            for (const handle of this.handles) if (handle.alive) handle.dispose();
            this.vm.dispose();
            this.runtime.dispose();
        } catch {
            QuickJsEngine.reset();
        }
        if (QuickJsEngine.isMemoryNearlyFull(this.module)) QuickJsEngine.reset();
    }
    //#endregion
}

function failedResult(error: SandboxError, logs: string[], tests: ScriptTestResult[]): ScriptResult {
    return {
        success: false,
        error: error.message,
        logs,
        tests,
        ...(error.errorLine !== undefined ? { errorLine: error.errorLine } : {}),
        ...(error.errorColumn !== undefined ? { errorColumn: error.errorColumn } : {}),
    };
}

/**
 * Executes one script in a fresh sandbox. Its changes to the request's URL,
 * method, headers and body are copied back onto it.
 */
async function executeScript(
    script: string,
    request: ScriptRequest,
    response: ScriptResponse | undefined,
    scopes: VariableScopes,
    exploration?: ScriptExploration,
): Promise<{ result: ScriptResult; model?: Record<string, unknown> }> {
    let module: QuickJSWASMModule;
    try {
        module = await QuickJsEngine.load();
    } catch (error) {
        return { result: failedResult(new SandboxError(`The script engine failed to load: ${ErrorCommon.messageOf(error)}`), [], []) };
    }

    const run = new SandboxRun({ module, scopes });
    try {
        const result = await run.execute(script, request, response, exploration);
        return { result, ...(run.exploredModel ? { model: run.exploredModel } : {}) };
    } finally {
        run.dispose();
    }
}

/** Compiles a script without running it. Returns null when it compiles, otherwise the error. */
export async function checkScriptSyntax(script: string): Promise<string | null> {
    const module = await QuickJsEngine.load();
    const runtime = QuickJsEngine.newRuntime(module, shouldInterruptAfterDeadline(Date.now() + SCRIPT_TIMEOUT_MS));
    const vm = runtime.newContext();
    try {
        // Evaluating the wrapper only defines the function; the body never runs.
        const result = vm.evalCode(wrapScript(script), SCRIPT_FILENAME);
        if (!result.error) {
            result.value.dispose();
            return null;
        }
        const error = describeSandboxError(vm, result.error, false, false);
        result.error.dispose();
        return error.errorLine ? `${error.message} (line ${error.errorLine})` : error.message;
    } finally {
        vm.dispose();
        runtime.dispose();
    }
}

/**
 * Scopes over a copy of the variables that record every change that lands,
 * so the changes can be applied to the real scopes afterwards.
 */
class RecordingScopes extends VariableScopes {
    readonly recorded: ScriptVariableWrite[] = [];

    constructor(variables: ScriptVariables) {
        const sources: VariableScopeSources = {};
        for (const [scope, items] of Object.entries(variables) as [VariableScopeName, Record<string, unknown>][]) {
            const dictionary = new Dictionary<string, unknown>();
            dictionary.items = { ...items };
            sources[scope] = dictionary;
        }
        super(sources);
    }

    override set(scope: VariableScopeName, name: string, value: unknown): boolean {
        const landed = super.set(scope, name, value);
        if (landed) this.recorded.push({ kind: 'set', scope, name, value });
        return landed;
    }

    override unset(scope: VariableScopeName, name: string): boolean {
        const removed = super.unset(scope, name);
        if (removed) this.recorded.push({ kind: 'unset', scope, name });
        return removed;
    }

    override markSecret(scope: VariableScopeName, name: string): void {
        super.markSecret(scope, name);
        this.recorded.push({ kind: 'markSecret', scope, name });
    }
}

/**
 * Runs one script against a copy of its variables. Everything going in and
 * out is plain data, so this can run on another thread.
 */
export async function runScriptJob(job: ScriptJob): Promise<ScriptJobResult> {
    const scopes = new RecordingScopes(job.variables);
    const request = { ...job.request, headers: { ...job.request.headers } };
    const { result, model } = await executeScript(job.script, request, job.response, scopes, job.exploration);
    return { result, request, writes: scopes.recorded, ...(model ? { model } : {}) };
}

/** Runs script jobs on the calling thread. The worker uses it, and so do tests. */
export const inProcessScripts: ScriptExecutor = { run: runScriptJob };
