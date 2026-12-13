import { STATUS_CODES } from 'node:http';
import { net, type ClientRequest, type IncomingMessage } from 'electron';
import type { ApiResponse } from "../../shared/api/apiRequestRunner";
import { responseTooLargeMessage, type ResolvedApiRequest } from "../../shared/types/resolvedApiRequest";
import type { RequestExecutor } from "../../shared/api/requestExecutor";
import { decodeResponseBody } from "../../shared/api/responseBodyEncoding";
import { HttpCommon } from "./httpCommon";

interface LoginChallenge {
    isProxy: boolean;
    scheme: string;
    host: string;
}

interface NtlmExchangeOptions {
    request: ResolvedApiRequest;
    inFlight: Map<string, () => void>;
}

/**
 * One NTLM request through Electron's `net` module, which runs the handshake
 * in Chromium's auth stack.
 */
class NtlmExchange<T> {
    //#region private
    private readonly request: ResolvedApiRequest;
    private readonly inFlight: Map<string, () => void>;
    private readonly startTime = process.hrtime.bigint();
    private readonly timeoutMs: number;
    private netRequest!: ClientRequest;
    private settled = false;
    private timeoutHandle: NodeJS.Timeout | undefined;
    private answered = false;
    private resolve!: (response: ApiResponse<T>) => void;

    private open(): ClientRequest {
        return net.request({
            method: this.request.method,
            url: this.request.url,
            useSessionCookies: true,
            credentials: 'include',
            redirect: 'manual',
        });
    }

    private startTimeout(): void {
        this.timeoutHandle = setTimeout(() => {
            this.netRequest.abort();
            this.finish({
                success: false,
                status: 0,
                statusText: 'Request Timed Out',
                headers: {},
                error: `Request exceeded the ${this.timeoutMs} ms timeout`,
                timedOut: true,
            } as ApiResponse<T>);
        }, this.timeoutMs);
    }

    private registerCancel(): void {
        if (!this.request.requestId) return;
        this.inFlight.set(this.request.requestId, () => {
            this.netRequest.abort();
            this.finish({
                success: false,
                status: 0,
                statusText: 'Request Canceled',
                headers: {},
                error: 'Request canceled by user',
                canceled: true,
            } as ApiResponse<T>);
        });
    }

    /**
     * Answers Chromium's login challenge. The credentials go only to the
     * request's own host, only for NTLM or Negotiate (never Basic, which
     * would send the password), and only once, so wrong credentials end with
     * the server's 401.
     */
    private answerLogin(challenge: LoginChallenge, callback: (username?: string, password?: string) => void): void {
        const { username, password, domain } = this.request.ntlm!;
        const host = new URL(this.request.url).hostname.toLowerCase();
        const scheme = challenge.scheme.toLowerCase();
        if (this.answered || challenge.isProxy || challenge.host.toLowerCase() !== host
            || (scheme !== 'ntlm' && scheme !== 'negotiate') || !username) {
            callback();
            return;
        }
        this.answered = true;
        callback(domain ? `${domain}\\${username}` : username, password ?? '');
    }

    /**
     * Follows a redirect on the same origin. Chromium would carry every
     * header to wherever a redirect points, so one to another origin is
     * returned instead of followed.
     */
    private onRedirect(statusCode: number, redirectUrl: string, responseHeaders: Record<string, string[]>): void {
        if (new URL(redirectUrl).origin === new URL(this.request.url).origin) {
            this.netRequest.followRedirect();
            return;
        }
        this.netRequest.abort();
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(responseHeaders)) {
            if (key.toLowerCase() !== 'set-cookie') headers[key.toLowerCase()] = value.join(', ');
        }
        const durationMs = this.elapsedMs();
        this.finish({ success: false, status: statusCode, statusText: STATUS_CODES[statusCode] ?? '', headers, durationMs, timingMs: { total: durationMs } });
    }

    private readResponse(response: IncomingMessage): void {
        const chunks: Buffer[] = [];
        const limit = HttpCommon.maxResponseBytesOf(this.request);
        let received = 0;

        response.on('data', chunk => {
            received += chunk.length;
            if (received > limit) {
                this.netRequest.abort();
                this.finish({
                    success: false,
                    status: 0,
                    statusText: 'Response Too Large',
                    headers: {},
                    error: responseTooLargeMessage(limit),
                } as ApiResponse<T>);
                return;
            }
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        response.on('end', () => this.finishResponse(response, chunks));
    }

    private finishResponse(response: IncomingMessage, chunks: Buffer[]): void {
        const durationMs = this.elapsedMs();
        const rawBuffer = Buffer.concat(chunks);
        const { data, isBase64 } = decodeResponseBody<T>(rawBuffer, HttpCommon.mimeTypeOf(response.headers['content-type']));

        this.finish({
            success: response.statusCode >= 200 && response.statusCode < 300,
            status: response.statusCode,
            statusText: response.statusMessage,
            data,
            headers: HttpCommon.flattenHeaders(response.headers),
            durationMs,
            timingMs: { total: durationMs },
            bodySizeBytes: rawBuffer.length,
            bodyIsBase64: isBase64,
            cookies: HttpCommon.cookiesOf(response.headers),
        });
    }

    private onError(error: Error): void {
        this.finish({
            success: false,
            status: 0,
            statusText: 'NTLM Request Failed',
            headers: {},
            error: error.message || 'NTLM authentication failed'
        } as ApiResponse<T>);
    }

    private elapsedMs(): number {
        return Number(process.hrtime.bigint() - this.startTime) / 1_000_000;
    }

    private finish(response: ApiResponse<T>): void {
        if (this.settled) return;
        this.settled = true;
        if (this.timeoutHandle) clearTimeout(this.timeoutHandle);
        if (this.request.requestId) this.inFlight.delete(this.request.requestId);
        this.resolve(response);
    }
    //#endregion

    //#region constructor
    constructor(options: NtlmExchangeOptions) {
        this.request = options.request;
        this.inFlight = options.inFlight;
        this.timeoutMs = HttpCommon.timeoutOf(options.request);
    }
    //#endregion

    //#region public
    /** Sends the request. Never rejects. */
    public run(): Promise<ApiResponse<T>> {
        return new Promise(resolve => {
            this.resolve = resolve;
            this.netRequest = this.open();
            this.startTimeout();
            this.registerCancel();
            Object.entries(this.request.headers).forEach(([key, value]) => this.netRequest.setHeader(key, value));
            this.netRequest.on('login', (challenge, callback) => this.answerLogin(challenge, callback));
            this.netRequest.on('redirect', (statusCode, _method, redirectUrl, headers) => this.onRedirect(statusCode, redirectUrl, headers));
            if (this.request.body) this.netRequest.write(this.request.body);
            this.netRequest.on('response', response => this.readResponse(response));
            this.netRequest.on('error', error => this.onError(error));
            this.netRequest.end();
        });
    }
    //#endregion
}

/**
 * Sends NTLM requests through Electron's `net` module, leaving the handshake
 * to Chromium and answering only its login challenge.
 *
 * `verifySSL: false` is not honoured here: Electron's net module validates
 * certificates through the session's own verifier, which is process-wide
 * rather than per-request.
 */
export class NtlmHttpExecutor implements RequestExecutor {
    //#region private
    private readonly inFlight = new Map<string, () => void>();
    //#endregion

    //#region public
    /** Sends a request that carries NTLM credentials. Never rejects; a failure is returned. */
    public execute<T = any>(resolved: ResolvedApiRequest): Promise<ApiResponse<T>> {
        return new NtlmExchange<T>({ request: resolved, inFlight: this.inFlight }).run();
    }

    public cancel(requestId: string): boolean {
        const abort = this.inFlight.get(requestId);
        if (!abort) return false;
        abort();
        return true;
    }
    //#endregion
}
