import { afterEach, describe, expect, it, vi } from 'vitest';
import { IpcScriptExecutor } from '@shared/scripting/ipcScriptExecutor';
import { IpcChannel } from '@shared/types/ipc';
import type { ScriptJob, ScriptJobResult } from '@shared/scripting/scriptContext';

const job: ScriptJob = {
    script: `orpheus.log('hi')`,
    request: { url: 'https://api.test', method: 'GET', headers: {} },
    variables: {},
};

function stubIpc(invoke: (channel: string, ...args: unknown[]) => Promise<unknown>) {
    vi.stubGlobal('window', { orpheus: { ipc: { invoke } } });
}

describe('IPC script executor', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('sends the job to the main process and returns its result', async () => {
        const result: ScriptJobResult = { result: { success: true, logs: ['hi'], tests: [] }, request: job.request, writes: [] };
        const invoke = vi.fn(async () => result);
        stubIpc(invoke);
        expect(await new IpcScriptExecutor().run(job)).toBe(result);
        expect(invoke).toHaveBeenCalledWith(IpcChannel.RUN_SCRIPT_JOB, job);
    });

    it('fails the script when the main process cannot be reached', async () => {
        stubIpc(async () => { throw new Error('An object could not be cloned.'); });
        const run = await new IpcScriptExecutor().run(job);
        expect(run.result).toEqual({ success: false, error: 'The script could not be run: An object could not be cloned.', logs: [], tests: [] });
        expect(run.request).toBe(job.request);
        expect(run.writes).toEqual([]);
    });
});
