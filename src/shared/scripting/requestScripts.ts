/**
 * Runs a request's pre-request and test scripts through a {@link ScriptExecutor}.
 *
 * Nothing here loads the script engine: the variables are copied into a job,
 * the executor runs it wherever it runs scripts, and the job's changes are
 * copied back onto the request and the real scopes.
 */

import type {
    ScriptExecutor,
    ScriptRequest,
    ScriptResponse,
    ScriptResult,
    ScriptVariableWrite,
} from './scriptContext';
import type { VariableScopes } from '../api/variableScopes';
import { HIDDEN_SECRETS_NOTE, type HiddenSecrets } from './hiddenSecrets';

/** Applies a script's variable changes to the real scopes, in the order it made them. */
export function applyScriptWrites(scopes: VariableScopes, writes: ScriptVariableWrite[]): void {
    for (const write of writes) {
        if (write.kind === 'set') scopes.set(write.scope, write.name, write.value);
        else if (write.kind === 'unset') scopes.unset(write.scope, write.name);
        else scopes.markSecret(write.scope, write.name);
    }
}

/**
 * Copies onto a request only the fields and headers a script changed from
 * what it was shown. Fields and headers the script left alone keep the
 * request's values, which may be fresher than what the script saw.
 */
export function applyScriptChanges(request: ScriptRequest, shown: ScriptRequest, after: ScriptRequest): void {
    if (after.url !== shown.url) request.url = after.url;
    if (after.method !== shown.method) request.method = after.method;
    if (after.body !== shown.body) request.body = after.body;
    for (const name of Object.keys(shown.headers)) {
        if (!(name in after.headers)) delete request.headers[name];
    }
    for (const [name, value] of Object.entries(after.headers)) {
        if (shown.headers[name] !== value) request.headers[name] = value;
    }
}

/**
 * Runs a script as a job and copies its changes back onto the request and scopes.
 * With `hidden`, the script sees no secrets, and a change that would store a
 * hidden marker is left out.
 */
async function runAgainstScopes(
    script: string,
    request: ScriptRequest,
    response: ScriptResponse | undefined,
    scopes: VariableScopes,
    executor: ScriptExecutor,
    hidden?: HiddenSecrets,
): Promise<ScriptResult> {
    if (!hidden) {
        const run = await executor.run({ script, request, response, variables: scopes.snapshot() });
        Object.assign(request, run.request);
        applyScriptWrites(scopes, run.writes);
        return run.result;
    }

    const shown = hidden.request(request);
    const run = await executor.run({
        script,
        request: { ...shown, headers: { ...shown.headers } },
        response: response && hidden.response(response),
        variables: hidden.variables(scopes.snapshot()),
    });
    applyScriptChanges(request, shown, run.request);
    const { kept, dropped } = hidden.writes(run.writes);
    applyScriptWrites(scopes, kept);
    const logs = [HIDDEN_SECRETS_NOTE, ...run.result.logs];
    if (dropped.length) logs.push(`Not saved, because the value held a hidden secret: ${dropped.join(', ')}`);
    return { ...run.result, logs };
}

/**
 * Run a **pre-request** script.
 *
 * The script receives a *mutable* `orpheus.request` so it can modify
 * headers, URL, body, etc. before the request is sent.
 */
export async function runPreRequestScript(
    script: string,
    request: ScriptRequest,
    scopes: VariableScopes,
    executor: ScriptExecutor,
    hidden?: HiddenSecrets,
): Promise<ScriptResult> {
    return runAgainstScopes(script, request, undefined, scopes, executor, hidden);
}

/**
 * Run a **test** (post-response) script.
 *
 * The script receives `orpheus.response` in addition to the request and
 * variables. Changes it makes to the response stay inside the sandbox.
 */
export async function runTestScript(
    script: string,
    request: ScriptRequest,
    response: ScriptResponse,
    scopes: VariableScopes,
    executor: ScriptExecutor,
    hidden?: HiddenSecrets,
): Promise<ScriptResult> {
    return runAgainstScopes(script, request, response, scopes, executor, hidden);
}
