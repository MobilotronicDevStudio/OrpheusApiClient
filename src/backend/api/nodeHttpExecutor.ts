/**
 * Pure Node.js HTTP executor that uses only built-in `http`/`https` modules.
 *
 * Safe for use inside `worker_threads` since it has no Electron dependencies.
 */

import http from 'node:http';
import https from 'node:https';
import type { ApiResponse } from '../../shared/api/apiRequestRunner';
import type { ResolvedApiRequest } from '../../shared/types/resolvedApiRequest';
import type { RequestExecutor } from '../../shared/api/requestExecutor';
import { HttpExchange } from './httpExchange';
import { HttpHop, type HopResult } from './httpHop';

const DEFAULT_MAX_SOCKETS_PER_ORIGIN = 20;
const DEFAULT_MAX_TOTAL_SOCKETS = 50;

/** The failure for an NTLM request, which only the app can send. */
function ntlmNotSupported<T>(): ApiResponse<T> {
    return {
        success: false,
        status: 0,
        statusText: 'Not Sent',
        headers: {},
        error: 'NTLM authentication is only available in the Orpheus app, so this request was not sent.',
    };
}

/**
 * Executes HTTP requests using only Node.js built-in modules.
 *
 * Maintains pooled `http.Agent` and `https.Agent` instances for connection
 * reuse across requests. Each call to {@link execute} is an
 * {@link HttpExchange}, and each request it sends an {@link HttpHop}.
 */
export class NodeHttpExecutor implements RequestExecutor {
    //#region private
    private readonly httpAgent: http.Agent;
    private readonly httpsAgent: https.Agent;
    private readonly inFlight = new Map<string, () => void>();

    private sendHop(request: ResolvedApiRequest, timeoutMs: number): Promise<HopResult> {
        return new HttpHop({
            request,
            timeoutMs,
            httpAgent: this.httpAgent,
            httpsAgent: this.httpsAgent,
            inFlight: this.inFlight,
        }).send();
    }
    //#endregion

    //#region constructor
    constructor(
        maxSocketsPerOrigin: number = DEFAULT_MAX_SOCKETS_PER_ORIGIN,
        maxTotalSockets: number = DEFAULT_MAX_TOTAL_SOCKETS,
    ) {
        this.httpAgent = new http.Agent({ keepAlive: true, maxSockets: maxSocketsPerOrigin, maxTotalSockets });
        this.httpsAgent = new https.Agent({ keepAlive: true, maxSockets: maxSocketsPerOrigin, maxTotalSockets });
    }
    //#endregion

    //#region public
    /**
     * Sends a resolved request over standard HTTP/HTTPS, following redirects
     * up to the configured limit.
     *
     * NTLM requests are refused: the handshake needs Electron's `net`
     * module, which `MainProcessHttpExecutor` uses in the app. Sent from here,
     * such a request would go out without its credentials.
     */
    public async execute<T = any>(resolved: ResolvedApiRequest): Promise<ApiResponse<T>> {
        if (resolved.ntlm) return ntlmNotSupported<T>();

        const exchange = new HttpExchange({
            request: resolved,
            sendHop: (request, timeoutMs) => this.sendHop(request, timeoutMs),
        });
        return exchange.run<T>();
    }

    public cancel(requestId: string): boolean {
        const abort = this.inFlight.get(requestId);
        if (!abort) return false;
        abort();
        return true;
    }

    public destroy(): void {
        this.httpAgent.destroy();
        this.httpsAgent.destroy();
    }
    //#endregion
}
