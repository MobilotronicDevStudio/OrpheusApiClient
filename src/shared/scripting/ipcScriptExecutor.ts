import { IpcChannel } from '../types/ipc';
import type { ScriptExecutor, ScriptJob, ScriptJobResult } from './scriptContext';
import { ErrorCommon } from '../common/errorCommon';

/**
 * Sends scripts to the main process, which runs them on its worker pool, so
 * a slow script never blocks the window.
 */
export class IpcScriptExecutor implements ScriptExecutor {
    async run(job: ScriptJob): Promise<ScriptJobResult> {
        try {
            return await window.orpheus.ipc.invoke(IpcChannel.RUN_SCRIPT_JOB, job) as ScriptJobResult;
        } catch (error) {
            const reason = ErrorCommon.messageOf(error);
            return {
                result: { success: false, error: `The script could not be run: ${reason}`, logs: [], tests: [] },
                request: job.request,
                writes: [],
            };
        }
    }
}
