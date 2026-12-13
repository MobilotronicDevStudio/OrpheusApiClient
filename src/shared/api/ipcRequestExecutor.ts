import { ApiResponse } from "./apiRequestRunner";
import { ResolvedApiRequest } from "../types/resolvedApiRequest";
import { IpcChannel } from "../types/ipc";
import type { RequestExecutor } from "./requestExecutor";
import { ErrorCommon } from "../common/errorCommon";

export class IpcRequestExecutor implements RequestExecutor {
    async execute<T = any>(resolved: ResolvedApiRequest): Promise<ApiResponse<T>> {
        try {
            const response = await window.orpheus.ipc.invoke(IpcChannel.EXECUTE_API_REQUEST, resolved);
            return response as ApiResponse<T>;
        } catch (error) {
            return {
                success: false,
                status: 0,
                statusText: 'IPC Request Failed',
                headers: {},
                error: ErrorCommon.messageOf(error, 'Unknown error occurred')
            };
        }
    }

    async cancel(requestId: string): Promise<boolean> {
        try {
            return await window.orpheus.ipc.invoke(IpcChannel.CANCEL_API_REQUEST, requestId) as boolean;
        } catch (error) {
            console.error('Failed to cancel request:', error);
            return false;
        }
    }
}
