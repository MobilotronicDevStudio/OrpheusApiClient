import type { ApiResponse } from "../../shared/api/apiRequestRunner";
import type { ResolvedApiRequest } from "../../shared/types/resolvedApiRequest";
import type { RequestExecutor } from "../../shared/api/requestExecutor";
import { ErrorCommon } from "../../shared/common/errorCommon";
import { NodeHttpExecutor } from "./nodeHttpExecutor";
import { NtlmHttpExecutor } from "./ntlmHttpExecutor";

/**
 * Executes the renderer's resolved requests in the main process.
 *
 * NTLM requests go to {@link NtlmHttpExecutor}, which needs Chromium's auth
 * stack; everything else to {@link NodeHttpExecutor}.
 */
export class MainProcessHttpExecutor implements RequestExecutor {
    //#region private
    private readonly nodeExecutor: NodeHttpExecutor;
    private readonly ntlmExecutor = new NtlmHttpExecutor();
    //#endregion

    //#region constructor
    constructor(maxSocketsPerOrigin?: number, maxTotalSockets?: number) {
        this.nodeExecutor = new NodeHttpExecutor(maxSocketsPerOrigin, maxTotalSockets);
    }
    //#endregion

    //#region public
    public async execute<T = any>(resolved: ResolvedApiRequest): Promise<ApiResponse<T>> {
        try {
            return resolved.ntlm
                ? await this.ntlmExecutor.execute<T>(resolved)
                : await this.nodeExecutor.execute<T>(resolved);
        } catch (error) {
            return {
                success: false,
                status: 0,
                statusText: 'Request Failed',
                headers: {},
                error: ErrorCommon.messageOf(error, 'Unknown error occurred'),
            };
        }
    }

    public cancel(requestId: string): boolean {
        return this.ntlmExecutor.cancel(requestId) || this.nodeExecutor.cancel(requestId);
    }

    public destroy(): void {
        this.nodeExecutor.destroy();
    }
    //#endregion
}
