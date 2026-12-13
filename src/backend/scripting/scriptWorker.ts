/**
 * Worker thread entry that runs scripts for `ScriptHost`, so a slow or
 * runaway script never blocks the thread that asked for it.
 */

import { parentPort } from 'node:worker_threads';
import { checkScriptSyntax, runScriptJob } from '../../shared/scripting/scriptRunner';
import type { ScriptWorkerRequest, ScriptWorkerResponse } from './scriptHost';
import { ErrorCommon } from '../../shared/common/errorCommon';

parentPort!.on('message', async (request: ScriptWorkerRequest) => {
    let response: ScriptWorkerResponse;
    try {
        response = request.kind === 'run'
            ? { id: request.id, kind: 'run', result: await runScriptJob(request.job) }
            : { id: request.id, kind: 'syntax', error: await checkScriptSyntax(request.script) };
    } catch (error) {
        response = { id: request.id, kind: 'failed', message: ErrorCommon.messageOf(error) };
    }
    parentPort!.postMessage(response);
});
