import { promisify } from 'node:util';
import zlib from 'node:zlib';
import type { ApiResponse, ParsedCookie } from '../../shared/api/apiRequestRunner';
import {
    DEFAULT_MAX_REDIRECTS,
    responseTooLargeMessage,
    type ResolvedApiRequest,
} from '../../shared/types/resolvedApiRequest';
import { decodeResponseBody } from '../../shared/api/responseBodyEncoding';
import { CookieJar } from '../../shared/api/cookieJar';
import { isSensitiveHeader } from '../../shared/assistant/sanitizer';
import { ErrorCommon } from '../../shared/common/errorCommon';
import { HttpCommon } from './httpCommon';
import type { HopError, HopResult } from './httpHop';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Methods that are safe to send again when a pooled connection turns out to
 * be dead, as RFC 9110 §9.2.2 allows. A POST or PATCH is never resent: the
 * server may have acted on it before the connection dropped.
 */
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE', 'PUT', 'DELETE']);

const MAX_STALE_CONNECTION_RETRIES = 3;

const DECOMPRESSORS: Record<string, (buffer: Buffer, options: zlib.ZlibOptions) => Promise<Buffer>> = {
    gzip: promisify(zlib.gunzip),
    'x-gzip': promisify(zlib.gunzip),
    deflate: promisify(zlib.inflate),
    br: promisify(zlib.brotliDecompress) as (buffer: Buffer, options: zlib.ZlibOptions) => Promise<Buffer>,
};

class ResponseTooLargeError extends Error {}

/**
 * Lets pending I/O callbacks run before a request picks a pooled socket.
 *
 * When a server closes an idle keep-alive connection while the event loop is
 * busy (a long synchronous script, say), its close sits unprocessed and the
 * agent still hands the dead socket out. Two `setImmediate` turns put a full
 * poll phase in between: on Windows one is enough, but on Linux the EOF is
 * only read in the next loop iteration.
 */
async function yieldToPendingIo(): Promise<void> {
    for (let i = 0; i < 2; i++) await new Promise<void>(resolve => setImmediate(resolve));
}

function isSameOrigin(from: string, location: string): boolean {
    return new URL(from).origin === new URL(location, from).origin;
}

export interface HttpExchangeOptions {
    request: ResolvedApiRequest;
    sendHop: (request: ResolvedApiRequest, timeoutMs: number) => Promise<HopResult>;
}

/**
 * One request from the caller's point of view: its hops, following redirects
 * within one overall deadline, with the cookies set anywhere along the chain.
 */
export class HttpExchange {
    //#region private
    private readonly request: ResolvedApiRequest;
    private readonly sendHop: (request: ResolvedApiRequest, timeoutMs: number) => Promise<HopResult>;
    private readonly startedAt = Date.now();
    private readonly timeoutMs: number;
    private readonly maxRedirects: number;
    private current: ResolvedApiRequest;
    private readonly redirectChain: string[] = [];
    /**
     * Cookies set anywhere along the chain. A login typically sets its
     * session cookie on the 302, so both the next hop and the caller's jar
     * need to see cookies from every hop, not just the last.
     */
    private readonly chainCookies: ParsedCookie[] = [];
    private readonly chainJar = new CookieJar();

    private elapsedMs(): number {
        return Date.now() - this.startedAt;
    }

    /**
     * Sends the current hop, moving to a new connection when the pooled one
     * turns out to be dead. Only idempotent requests are resent, and only
     * when nothing of a response arrived.
     */
    private async sendSingleHop(): Promise<HopResult> {
        const idempotent = IDEMPOTENT_METHODS.has(this.current.method.toUpperCase());
        for (let attempt = 0; ; attempt++) {
            await yieldToPendingIo();
            const result = await this.sendHop(this.current, Math.max(this.timeoutMs - this.elapsedMs(), 1));
            const retry = result.error?.staleConnection && idempotent
                && attempt < MAX_STALE_CONNECTION_RETRIES
                && this.timeoutMs - this.elapsedMs() > 0;
            if (!retry) return result;
        }
    }

    private collectCookies(result: HopResult): void {
        const cookies = result.cookies.map(cookie =>
            this.current.url === this.request.url ? cookie : { ...cookie, sourceUrl: this.current.url },
        );
        this.chainCookies.push(...cookies);
        this.chainJar.storeFromResponse(this.current.url, cookies);
    }

    private shouldFollow(result: HopResult, hop: number): boolean {
        return REDIRECT_STATUSES.has(result.status)
            && !!result.location
            && hop < this.maxRedirects
            && !(this.current.sameOriginRedirectsOnly && !isSameOrigin(this.current.url, result.location));
    }

    private followRedirect(result: HopResult): void {
        this.current = this.redirectedRequest(result);
        this.addChainCookies();
        this.redirectChain.push(this.current.url);
    }

    private redirectedRequest(result: HopResult): ResolvedApiRequest {
        const nextUrl = new URL(result.location!, this.current.url);
        const sameOrigin = isSameOrigin(this.current.url, result.location!);

        // 303 always collapses to GET; 301/302 do so for POST, matching what
        // browsers and every other HTTP client actually do.
        const collapsesToGet = result.status === 303
            || ((result.status === 301 || result.status === 302) && this.current.method === 'POST');

        const headers = { ...this.current.headers };
        // Never leak credentials to a host the user did not address.
        if (!sameOrigin) this.dropCredentialHeaders(headers);
        if (collapsesToGet) {
            for (const name of Object.keys(headers)) {
                const lower = name.toLowerCase();
                if (lower === 'content-type' || lower === 'content-length') delete headers[name];
            }
        }

        return {
            ...this.current,
            url: nextUrl.toString(),
            method: collapsesToGet ? 'GET' : this.current.method,
            body: collapsesToGet ? undefined : this.current.body,
            headers,
        };
    }

    private dropCredentialHeaders(headers: Record<string, string>): void {
        const extra = new Set((this.current.credentialHeaders ?? []).map(name => name.toLowerCase()));
        for (const name of Object.keys(headers)) {
            if (isSensitiveHeader(name) || extra.has(name.toLowerCase())) delete headers[name];
        }
    }

    /**
     * Appends cookies set earlier in the chain to the next hop's `Cookie`
     * header. Names the header already carries are left alone.
     */
    private addChainCookies(): void {
        const matching = this.chainJar.cookiesFor(this.current.url);
        if (matching.length === 0) return;

        const headers = this.current.headers;
        const key = Object.keys(headers).find(h => h.toLowerCase() === 'cookie') ?? 'Cookie';
        const existing = headers[key] ?? '';
        const present = new Set(existing.split(';').map(part => part.split('=')[0].trim()).filter(Boolean));
        const added = matching.filter(c => !present.has(c.name)).map(c => `${c.name}=${c.value}`);
        if (added.length === 0) return;

        this.current.headers = { ...headers, [key]: [existing, ...added].filter(Boolean).join('; ') };
    }

    /**
     * Decompresses a response body according to its `Content-Encoding`, off
     * the main thread and to at most the size limit, so a small compressed
     * payload can't expand to fill memory. Falls back to the raw bytes when
     * the encoding is unknown or the payload turns out not to be compressed.
     */
    private async decompress(buffer: Buffer, encoding: string | undefined): Promise<Buffer> {
        const decompress = encoding ? DECOMPRESSORS[encoding.trim().toLowerCase()] : undefined;
        if (!buffer.length || !decompress) return buffer;

        const limit = HttpCommon.maxResponseBytesOf(this.request);
        try {
            return await decompress(buffer, { maxOutputLength: limit });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError) {
                throw new ResponseTooLargeError(responseTooLargeMessage(limit));
            }
            return buffer;
        }
    }

    private async finalResponse<T>(result: HopResult): Promise<ApiResponse<T>> {
        const totalMs = this.elapsedMs();
        const decompressed = await this.decompress(result.rawBuffer, result.headers['content-encoding']);
        const { data, isBase64 } = decodeResponseBody<T>(decompressed, result.mimeType);

        return {
            success: result.status >= 200 && result.status < 300,
            status: result.status,
            statusText: result.statusText,
            data,
            headers: result.headers,
            durationMs: totalMs,
            timingMs: { ...result.timing, total: totalMs },
            bodySizeBytes: decompressed.length,
            bodyIsBase64: isBase64,
            cookies: this.chainCookies,
            redirectChain: this.chainOrUndefined(),
        };
    }

    private hopFailure<T>(error: HopError): ApiResponse<T> {
        return {
            success: false,
            status: 0,
            statusText: error.timedOut ? 'Request Timed Out'
                : error.canceled ? 'Request Canceled'
                : error.tooLarge ? 'Response Too Large'
                : 'Request Failed',
            headers: {},
            error: error.message,
            timedOut: error.timedOut,
            canceled: error.canceled,
            durationMs: this.elapsedMs(),
            redirectChain: this.chainOrUndefined(),
        };
    }

    private timeoutResponse<T>(): ApiResponse<T> {
        return {
            success: false,
            status: 0,
            statusText: 'Request Timed Out',
            headers: {},
            error: `Request exceeded the ${this.timeoutMs} ms timeout`,
            timedOut: true,
            durationMs: this.timeoutMs,
            redirectChain: this.chainOrUndefined(),
        };
    }

    private unexpectedFailure<T>(error: unknown): ApiResponse<T> {
        return {
            success: false,
            status: 0,
            statusText: error instanceof ResponseTooLargeError ? 'Response Too Large' : 'Request Failed',
            headers: {},
            error: ErrorCommon.messageOf(error, 'Unknown error occurred'),
            durationMs: this.elapsedMs(),
        };
    }

    private chainOrUndefined(): string[] | undefined {
        return this.redirectChain.length ? this.redirectChain : undefined;
    }
    //#endregion

    //#region constructor
    constructor(options: HttpExchangeOptions) {
        this.request = options.request;
        this.sendHop = options.sendHop;
        this.timeoutMs = HttpCommon.timeoutOf(options.request);
        this.maxRedirects = options.request.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
        this.current = options.request;
    }
    //#endregion

    //#region public
    /** Sends the request, following redirects up to the limit. Never rejects; a failure is returned. */
    public async run<T = any>(): Promise<ApiResponse<T>> {
        try {
            for (let hop = 0; ; hop++) {
                if (this.timeoutMs - this.elapsedMs() <= 0) return this.timeoutResponse();

                const result = await this.sendSingleHop();
                if (result.error) return this.hopFailure(result.error);

                this.collectCookies(result);
                if (!this.shouldFollow(result, hop)) return await this.finalResponse<T>(result);
                this.followRedirect(result);
            }
        } catch (error) {
            return this.unexpectedFailure(error);
        }
    }
    //#endregion
}
