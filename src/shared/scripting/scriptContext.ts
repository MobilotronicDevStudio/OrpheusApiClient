
import type { VariableScopeName } from '../api/variableScopes';

export interface ScriptRequest {
    /** The fully resolved URL (after variable substitution). */
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
}

export interface ScriptResponse {
    status: number;
    statusText: string;
    data: unknown;
    headers: Record<string, string>;
    durationMs?: number;
}

export interface ScriptTestResult {
    name: string;
    passed: boolean;
    error?: string;
}

/**
 * Fluent assertion object returned by `orpheus.expect()`.
 *
 * Every matcher throws on failure, which the enclosing `orpheus.test()` block
 * catches and records.
 */
export interface OrpheusExpectation {
    /** Strict equality (`Object.is`). */
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    /** Value is `null` or `undefined`. */
    toBeNullish(): void;
    toContain(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    toBeLessThan(expected: number): void;
    toHaveProperty(name: string): void;
    toMatch(pattern: RegExp | string): void;
    not: Omit<OrpheusExpectation, 'not'>;
}

/**
 * Read/write access to one variable scope.
 *
 * Writes take effect immediately for the rest of the current request and for
 * every request that follows in the same collection run.
 */
export interface ScriptVariableScope {
    get(name: string): unknown;
    /** Writes a variable into this scope; `{ secret: true }` also marks it secret. */
    set(name: string, value: unknown, options?: { secret?: boolean }): void;
    unset(name: string): void;
    has(name: string): boolean;
}

/**
 * The `orpheus` helper object injected into every script scope.
 *
 * Pre-request scripts receive `orpheus.request` (mutable) and the variable
 * scopes. Test scripts additionally receive `orpheus.response` (read-only).
 */
export interface OrpheusScriptHelper {
    request: ScriptRequest;
    response?: ScriptResponse;
    /**
     * Request-scoped variables.
     *
     * Highest precedence, and the shortest-lived: they persist for the current
     * execution and chain into later requests in a serial collection run.
     */
    variables: ScriptVariableScope;
    /** The execution plan's variables. Kept for the run only, never persisted. */
    planVariables: ScriptVariableScope;
    /** Active environment's variables. Persisted after the run. */
    environment: ScriptVariableScope;
    /** The owning collection's variables. Persisted with the collection. */
    collectionVariables: ScriptVariableScope;
    /** Application-wide variables, lowest precedence. Persisted after the run. */
    globals: ScriptVariableScope;
    /**
     * Reads a variable the way the request runner does, walking request,
     * plan, environment, collection, then globals, without caring which scope wins.
     */
    resolve(name: string): unknown;
    /** Simple console-style logging; messages are collected and can be surfaced in the UI. */
    log: (...args: unknown[]) => void;
    /**
     * Declares a named assertion block.
     *
     * The block runs immediately. A thrown assertion is recorded as a failed
     * test rather than aborting the rest of the script, so one bad expectation
     * does not hide the others.
     */
    test: (name: string, fn: () => void) => void;
    expect: (actual: unknown) => OrpheusExpectation;
    /** In an invariant suite's rules: the step just taken. */
    step?: ExplorationStep;
    /** In an invariant suite's rules: the probes' responses after the step, by request name. */
    probes?: Record<string, ExplorationProbe>;
    /** In an invariant suite's rules: what the rules keep track of. It lasts for the sequence. */
    model?: Record<string, unknown>;
    /** In an invariant suite's rules: a rule that must hold after every step. Fails like `test`. */
    invariant?: (name: string, fn: () => void) => void;
}

export interface ExplorationStep {
    /** 1 for the first action after setup. */
    index: number;
    /** The request's name. */
    action: string;
    /** The values the step's inputs got. */
    inputs: Record<string, unknown>;
    response: { status: number; data: unknown };
}

export interface ExplorationProbe {
    status: number;
    data: unknown;
}

/** What an invariant suite's rules get on top of a test script's helper. */
export interface ScriptExploration {
    step: ExplorationStep;
    probes: Record<string, ExplorationProbe>;
    model: Record<string, unknown>;
}

export interface ScriptResult {
    /** True when the script neither threw nor recorded a failing test. */
    success: boolean;
    /** Results of every `orpheus.test()` block, in declaration order. */
    tests: ScriptTestResult[];
    error?: string;
    logs: string[];
    /** Line number in the user's script where the error occurred (1-based). */
    errorLine?: number;
    /** Column number in the user's script where the error occurred (1-based). */
    errorColumn?: number;
}

/** A copy of the variables a script can use. Scopes the run has no access to are left out. */
export type ScriptVariables = Partial<Record<VariableScopeName, Record<string, unknown>>>;

/** A change a script made to the variables, applied to the real scopes after it ran. */
export type ScriptVariableWrite =
    | { kind: 'set'; scope: VariableScopeName; name: string; value: unknown }
    | { kind: 'unset'; scope: VariableScopeName; name: string }
    | { kind: 'markSecret'; scope: VariableScopeName; name: string };

/** Everything one script run needs, as plain data that can be sent to another thread. */
export interface ScriptJob {
    script: string;
    request: ScriptRequest;
    /** Response exposed as `orpheus.response`; only test scripts get one. */
    response?: ScriptResponse;
    variables: ScriptVariables;
    /** Present when the script is an invariant suite's rules. */
    exploration?: ScriptExploration;
}

export interface ScriptJobResult {
    result: ScriptResult;
    request: ScriptRequest;
    /** Variable changes, in the order the script made them. */
    writes: ScriptVariableWrite[];
    /** The rules' model after they ran, when the job had an exploration. */
    model?: Record<string, unknown>;
}

/** Runs script jobs, on the calling thread or another one. */
export interface ScriptExecutor {
    run(job: ScriptJob): Promise<ScriptJobResult>;
}

/** Checks that a script compiles, without running it. */
export interface ScriptSyntaxChecker {
    /** The compile error, or null when the script compiles. */
    checkSyntax(script: string): Promise<string | null>;
}
