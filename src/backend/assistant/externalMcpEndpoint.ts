/**
 * Exposes the assistant's MCP server to AI tools outside Orpheus (Claude
 * Code, Claude Desktop, VS Code, Cursor) over MCP's Streamable HTTP
 * transport, so a developer can drive Orpheus with the assistant they
 * already use.
 *
 * It is a door into the app, so every request passes three checks before the
 * MCP SDK sees it:
 *  1. it is addressed to localhost (defeats DNS rebinding from web pages);
 *  2. it carries no browser `Origin` (web pages cannot call it at all);
 *  3. it presents the bearer token (other local programs cannot either).
 * Behind that, the usual rules still hold: outputs are sanitized and runs
 * need the user's approval unless they chose otherwise.
 *
 * Each client session gets its own MCP server, because request ids and body
 * handles are per conversation. Electron-free; tested over real HTTP.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { ErrorCommon } from '../../shared/common/errorCommon';

export const MCP_PATH = '/mcp';

/** Default port: fixed, so a registration survives restarts. */
export const DEFAULT_EXTERNAL_PORT = 47_319;

/** Concurrent client sessions kept; the oldest is closed beyond this. */
const MAX_SESSIONS = 8;

const MAX_BODY_BYTES = 1024 * 1024;

export function generateToken(): string {
    return randomBytes(32).toString('base64url');
}

export interface ExternalEndpointOptions {
    port: number;
    token: string;
    createServer: () => McpServer;
}

interface Session {
    transport: StreamableHTTPServerTransport;
    server: McpServer;
}

export class ExternalMcpEndpoint {
    //#region private
    private http: Server | null = null;
    private readonly sessions = new Map<string, Session>();
    private boundPort = 0;

    private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (url.pathname !== MCP_PATH) return respond(res, 404, 'Not found.');

        // 1. Addressed to us by a localhost name; a rebound DNS name fails here.
        const host = (req.headers.host ?? '').toLowerCase();
        const allowedHosts = [`127.0.0.1:${this.boundPort}`, `localhost:${this.boundPort}`, `[::1]:${this.boundPort}`];
        if (!allowedHosts.includes(host)) return respond(res, 403, 'Forbidden host.');

        // 2. Browsers always send Origin on cross-origin requests; MCP clients don't.
        if (req.headers.origin !== undefined) return respond(res, 403, 'Requests from web pages are not allowed.');

        // 3. The token, compared in constant time.
        if (!this.authorized(req.headers.authorization)) {
            res.setHeader('WWW-Authenticate', 'Bearer');
            return respond(res, 401, 'Missing or invalid access token.');
        }

        const sessionId = header(req.headers['mcp-session-id']);
        const existing = sessionId ? this.sessions.get(sessionId) : undefined;
        const body = req.method === 'POST' ? await readJson(req) : undefined;
        if (body instanceof Error) return respond(res, 400, body.message);

        if (existing) {
            await existing.transport.handleRequest(req, res, body);
            return;
        }
        if (sessionId) return respond(res, 404, 'Unknown or expired session. Reconnect the client.');

        if (req.method !== 'POST' || !isInitializeRequest(body)) {
            return respond(res, 400, 'Start a session with an initialize request.');
        }

        await this.startSession().transport.handleRequest(req, res, body);
    }

    private startSession(): Session {
        const server = this.options.createServer();
        const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: id => {
                this.sessions.set(id, session);
                this.evictOldest();
            },
        });
        const session: Session = { transport, server };

        transport.onclose = () => {
            if (transport.sessionId) this.sessions.delete(transport.sessionId);
            void server.close().catch(() => {});
        };
        void server.connect(transport);
        return session;
    }

    private evictOldest(): void {
        while (this.sessions.size > MAX_SESSIONS) {
            const [oldestId, oldest] = this.sessions.entries().next().value!;
            this.sessions.delete(oldestId);
            void oldest.transport.close().catch(() => {});
        }
    }

    private authorized(value: string | undefined): boolean {
        const expected = Buffer.from(`Bearer ${this.options.token}`);
        const given = Buffer.from(value ?? '');
        return given.length === expected.length && timingSafeEqual(given, expected);
    }
    //#endregion

    //#region constructor
    constructor(private readonly options: ExternalEndpointOptions) {}
    //#endregion

    //#region public
    /** The port actually listened on (resolves port 0 in tests). */
    get port(): number {
        return this.boundPort;
    }

    get url(): string {
        return `http://127.0.0.1:${this.boundPort}${MCP_PATH}`;
    }

    get sessionCount(): number {
        return this.sessions.size;
    }

    /** Starts listening on 127.0.0.1 only. Rejects when the port is taken. */
    start(): Promise<void> {
        if (this.http) return Promise.resolve();

        const http = createServer((req, res) => {
            this.handle(req, res).catch(error => {
                if (!res.headersSent) respond(res, 500, ErrorCommon.messageOf(error, 'Internal error'));
            });
        });

        return new Promise((resolve, reject) => {
            http.once('error', error => {
                reject((error as NodeJS.ErrnoException).code === 'EADDRINUSE'
                    ? new Error(`Port ${this.options.port} is already in use. Choose another port in the assistant settings.`)
                    : error);
            });
            // 127.0.0.1, never 0.0.0.0: nothing on the network can reach it.
            http.listen(this.options.port, '127.0.0.1', () => {
                this.http = http;
                this.boundPort = (http.address() as AddressInfo).port;
                resolve();
            });
        });
    }

    async stop(): Promise<void> {
        const sessions = [...this.sessions.values()];
        this.sessions.clear();
        await Promise.all(sessions.map(s => s.transport.close().catch(() => {})));

        const http = this.http;
        this.http = null;
        if (!http) return;
        http.closeAllConnections?.();
        await new Promise<void>(resolve => http.close(() => resolve()));
    }
    //#endregion
}

function header(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

function respond(res: ServerResponse, status: number, message: string): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

function readJson(req: IncomingMessage): Promise<unknown> {
    return new Promise(resolve => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                resolve(new Error('Request body too large.'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
            } catch {
                resolve(new Error('Request body is not valid JSON.'));
            }
        });
        req.on('error', error => resolve(error));
    });
}
