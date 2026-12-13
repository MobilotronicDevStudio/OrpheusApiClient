import { ipcMain } from 'electron';
import { IpcChannel } from '../../shared/types/ipc';
import { isScriptJob } from '../scripting/scriptHost';
import type { ScriptExecutor, ScriptJobResult } from '../../shared/scripting/scriptContext';

/** Runs the renderer's scripts on the main process's script host. */
export class ScriptHandlers {
    //#region private
    private readonly scripts: ScriptExecutor;
    //#endregion

    //#region constructor
    constructor(scripts: ScriptExecutor) {
        this.scripts = scripts;
    }
    //#endregion

    //#region public
    public register(): void {
        ipcMain.handle(IpcChannel.RUN_SCRIPT_JOB, async (_event, job: unknown): Promise<ScriptJobResult> => {
            if (!isScriptJob(job)) {
                return {
                    result: { success: false, error: 'The script could not be run: the request to run it was malformed.', logs: [], tests: [] },
                    request: { url: '', method: '', headers: {} },
                    writes: [],
                };
            }
            return this.scripts.run(job);
        });
    }
    //#endregion
}
