import type { IpcResult } from '../../shared/assistant/assistantSettings';
import { ErrorCommon } from '../../shared/common/errorCommon';

export class IpcCommon {
    //#region public
    /** Runs the work, answering with its value or with the error's message instead of rejecting. */
    public static async attempt<T>(work: () => T | Promise<T>): Promise<IpcResult<T>> {
        try {
            return { ok: true, value: await work() };
        } catch (error) {
            return { ok: false, error: ErrorCommon.messageOf(error) };
        }
    }
    //#endregion
}
