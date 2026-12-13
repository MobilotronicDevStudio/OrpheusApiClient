import http from 'node:http';
import https from 'node:https';
import type { Socket } from 'node:net';
import type { ParsedCookie, ResponseTimingMs } from '../../shared/api/apiRequestRunner';
import { responseTooLargeMessage, type ResolvedApiRequest } from '../../shared/types/resolvedApiRequest';
import { HttpCommon } from './httpCommon';

const STALE_CONNECTION_CODES = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED']);

export interface HopError {
    message: string;
    timedOut?: boolean;
    canceled?: boolean;
    /** The request went out on a pooled socket that the server had already closed. */
    staleConnection?: boolean;
    tooLarge?: boolean;
}

export interface HopResult {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    cookies: ParsedCookie[];
    rawBuffer: Buffer;
    mimeType: string;
    timing: ResponseTimingMs;
    location?: string;
    error?: HopError;
}

export interface HttpHopOptions {
    request: ResolvedApiRequest;
    timeoutMs: number;
    httpAgent: http.Agent;
    httpsAgent: https.Agent;
    inFlight: Map<string, () => void>;
}

/** When each phase of a hop happened, from `process.hrtime`. */
interface HopMarks {
    start: bigint;
    dns?: bigint;
    connect?: bigint;
    secure?: bigint;
    firstByte?: bigint;
}

/**
 * One HTTP request and its response, over Node's `http` or `https`, with a
 * per-phase timing breakdown. Redirects are left to the caller.
 */
export class HttpHop {
    //#region private
    private readonly request: ResolvedApiRequest;
    private readonly timeoutMs: number;
    private readonly httpAgent: http.Agent;
    private readonly httpsAgent: https.Agent;
    private readonly inFlight: Map<string, () => void>;
    private readonly url: URL;
    private readonly isHttps: boolean;
    private marks!: HopMarks;
    private reusedSocket = false;
    private settled = false;
    private resolve!: (result: HopResult) => void;
    private req!: http.ClientRequest;

    private requestOptions(): https.RequestOptions {
        const headers: Record<string, string> = { ...this.request.headers };
        if (this.request.body !== undefined && !HttpCommon.hasHeader(headers, 'content-length')) {
            headers['Content-Length'] = String(Buffer.byteLength(this.request.body));
        }
        if (!HttpCommon.hasHeader(headers, 'accept-encoding')) {
            headers['Accept-Encoding'] = 'gzip, deflate, br';
        }

        const options: https.RequestOptions = {
            hostname: this.url.hostname,
            port: this.url.port || (this.isHttps ? 443 : 80),
            path: this.url.pathname + this.url.search,
            method: this.request.method,
            headers,
            agent: this.isHttps ? this.httpsAgent : this.httpAgent,
        };

        if (this.isHttps && this.request.verifySSL === false) {
            // Per-request opt-out for self-signed / expired certificates.
            // A dedicated agent keeps the relaxed setting from leaking into
            // the pooled connections used by every other request.
            options.agent = new https.Agent({ keepAlive: false, rejectUnauthorized: false });
            options.rejectUnauthorized = false;
        }
        return options;
    }

    private open(): http.ClientRequest {
        const requestFn = this.isHttps ? https.request : http.request;
        return requestFn(this.requestOptions(), response => this.readResponse(response));
    }

    private watchSocket(socket: Socket): void {
        // A pooled socket is handed over already connected, so none of the
        // events below will fire for it. Listening anyway would add three
        // listeners to the socket on every request it serves.
        this.reusedSocket = this.req.reusedSocket === true || (!socket.connecting && socket.readyState === 'open');
        if (this.reusedSocket) return;

        socket.once('lookup', () => { this.marks.dns = process.hrtime.bigint(); });
        socket.once('connect', () => { this.marks.connect = process.hrtime.bigint(); });
        socket.once('secureConnect', () => { this.marks.secure = process.hrtime.bigint(); });
    }

    private readResponse(response: http.IncomingMessage): void {
        this.marks.firstByte = process.hrtime.bigint();
        const chunks: Buffer[] = [];
        const limit = HttpCommon.maxResponseBytesOf(this.request);
        let received = 0;

        response.on('data', (chunk: Buffer) => {
            received += chunk.length;
            if (received > limit) {
                this.req.destroy();
                this.fail(responseTooLargeMessage(limit), { tooLarge: true });
                return;
            }
            chunks.push(chunk);
        });
        response.on('error', error => this.fail(error.message || 'Response stream failed'));
        response.on('end', () => this.finish(response, chunks));
    }

    private finish(response: http.IncomingMessage, chunks: Buffer[]): void {
        this.settle({
            status: response.statusCode ?? 0,
            statusText: response.statusMessage ?? '',
            headers: HttpCommon.flattenHeaders(response.headers),
            cookies: HttpCommon.cookiesOf(response.headers),
            rawBuffer: Buffer.concat(chunks),
            mimeType: HttpCommon.mimeTypeOf(response.headers['content-type']),
            timing: this.timing(process.hrtime.bigint()),
            location: response.headers.location,
        });
    }

    private timing(end: bigint): ResponseTimingMs {
        const { start, dns, connect, secure, firstByte } = this.marks;
        const toMs = (from: bigint, to: bigint) => Number(to - from) / 1_000_000;

        const timing: ResponseTimingMs = { total: toMs(start, end), connectionReused: this.reusedSocket };
        if (dns !== undefined) timing.dns = toMs(start, dns);
        if (connect !== undefined) timing.tcp = toMs(dns ?? start, connect);
        if (this.isHttps && secure !== undefined && connect !== undefined) timing.tls = toMs(connect, secure);
        // On a reused socket there is no connect timestamp to measure from, so
        // time-to-first-byte runs from the start of the hop. Requiring a
        // connect timestamp dropped TTFB for every keep-alive request.
        if (firstByte !== undefined) {
            timing.ttfb = toMs(secure ?? connect ?? start, firstByte);
            timing.transfer = toMs(firstByte, end);
        }
        return timing;
    }

    private onTimeout(): void {
        const message = `Request exceeded the ${this.timeoutMs} ms timeout`;
        this.req.destroy(new Error(message));
        this.fail(message, { timedOut: true });
    }

    private onError(error: NodeJS.ErrnoException): void {
        // A pooled socket that fails before any response byte arrives was
        // most likely closed by the server while idle.
        const staleConnection = this.reusedSocket && this.marks.firstByte === undefined
            && STALE_CONNECTION_CODES.has(error.code ?? '');
        this.fail(error.message || 'Request failed', staleConnection ? { staleConnection } : {});
    }

    private registerCancel(): void {
        if (!this.request.requestId) return;
        this.inFlight.set(this.request.requestId, () => {
            this.req.destroy(new Error('Request canceled'));
            this.fail('Request canceled by user', { canceled: true });
        });
    }

    private fail(message: string, flags: Omit<HopError, 'message'> = {}): void {
        this.settle({
            status: 0,
            statusText: '',
            headers: {},
            cookies: [],
            rawBuffer: Buffer.alloc(0),
            mimeType: '',
            timing: { total: 0 },
            error: { message, ...flags },
        });
    }

    private settle(result: HopResult): void {
        if (this.settled) return;
        this.settled = true;
        if (this.request.requestId) this.inFlight.delete(this.request.requestId);
        this.resolve(result);
    }
    //#endregion

    //#region constructor
    constructor(options: HttpHopOptions) {
        this.request = options.request;
        this.timeoutMs = options.timeoutMs;
        this.httpAgent = options.httpAgent;
        this.httpsAgent = options.httpsAgent;
        this.inFlight = options.inFlight;
        this.url = new URL(options.request.url);
        this.isHttps = this.url.protocol === 'https:';
    }
    //#endregion

    //#region public
    /** Sends the request and reads the response. Never rejects; a failure is returned. */
    public send(): Promise<HopResult> {
        return new Promise(resolve => {
            this.resolve = resolve;
            this.marks = { start: process.hrtime.bigint() };
            this.req = this.open();
            this.req.on('socket', socket => this.watchSocket(socket));
            this.req.setTimeout(this.timeoutMs, () => this.onTimeout());
            this.req.on('error', error => this.onError(error));
            this.registerCancel();
            if (this.request.body !== undefined) this.req.write(this.request.body);
            this.req.end();
        });
    }
    //#endregion
}
