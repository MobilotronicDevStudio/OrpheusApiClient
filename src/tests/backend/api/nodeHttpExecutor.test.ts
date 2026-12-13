import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeHttpExecutor } from '@/backend/api/nodeHttpExecutor';

/**
 * Blocks the event loop, as a long synchronous script does. The server's close
 * reaches the client's socket but isn't processed, so the pool still offers
 * the dead connection: the race behind the reported ECONNRESET.
 */
const blockEventLoop = (ms: number) => {
    const until = Date.now() + ms;
    while (Date.now() < until) { /* busy */ }
};

interface TestServer {
    url: string;
    received: string[];
    /** Closes every idle keep-alive connection, as a server's idle timeout would. */
    dropIdleConnections(): void;
    close(): Promise<void>;
}

/**
 * A server that, like many in production, doesn't advertise its keep-alive
 * timeout, so the client can't know when it will drop an idle connection.
 */
async function startServer(handler?: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<TestServer> {
    const received: string[] = [];
    const idle = new Set<Socket>();
    const server = http.createServer((req, res) => {
        idle.delete(req.socket);
        let body = '';
        req.on('data', chunk => (body += chunk));
        req.on('end', () => {
            received.push(`${req.method} ${req.url}${body ? ` ${body}` : ''}`);
            res.on('finish', () => idle.add(req.socket));
            if (handler) return handler(req, res);
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ ok: true, path: req.url }));
        });
    });
    server.keepAliveTimeout = 60_000;
    // Node advertises `Keep-Alive: timeout=…`; real servers often don't.
    server.on('request', (_req, res) => {
        const writeHead = res.writeHead.bind(res);
        res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
            res.removeHeader('keep-alive');
            return writeHead(...args);
        }) as typeof res.writeHead;
    });
    server.on('connection', socket => socket.on('close', () => idle.delete(socket)));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${port}`,
        received,
        dropIdleConnections() {
            for (const socket of idle) socket.destroy();
            idle.clear();
        },
        close: () => new Promise(resolve => {
            server.closeAllConnections();
            server.close(() => resolve());
        }),
    };
}

describe('NodeHttpExecutor keep-alive', () => {
    const cleanups: (() => unknown)[] = [];
    afterEach(async () => {
        for (const cleanup of cleanups.splice(0)) await cleanup();
    });

    async function setup(handler?: Parameters<typeof startServer>[0]) {
        const server = await startServer(handler);
        const executor = new NodeHttpExecutor();
        cleanups.push(() => server.close(), () => executor.destroy());
        return { server, executor };
    }

    it('adds no listeners to a socket it reuses', async () => {
        const warnings: string[] = [];
        const onWarning = (warning: Error) => warnings.push(warning.name);
        process.on('warning', onWarning);
        cleanups.push(() => process.off('warning', onWarning));
        const { server, executor } = await setup();

        const first = await executor.execute({ url: `${server.url}/0`, method: 'GET', headers: {} });
        for (let i = 1; i < 15; i++) {
            await executor.execute({ url: `${server.url}/${i}`, method: 'GET', headers: {} });
        }
        await new Promise(resolve => setTimeout(resolve, 10));

        expect(warnings).not.toContain('MaxListenersExceededWarning');
        // The fresh connection still reports when it connected.
        expect(first.timingMs?.connectionReused).toBe(false);
        expect(first.timingMs?.tcp).toBeTypeOf('number');
    });

    it('sends a GET on a live connection after the server closed the pooled one', async () => {
        const { server, executor } = await setup();
        const first = await executor.execute({ url: `${server.url}/one`, method: 'GET', headers: {} });
        expect(first.status).toBe(200);

        server.dropIdleConnections();
        blockEventLoop(100);

        const second = await executor.execute({ url: `${server.url}/two`, method: 'GET', headers: {} });
        expect(second.error).toBeUndefined();
        expect(second.status).toBe(200);
        expect(second.data).toEqual({ ok: true, path: '/two' });
        expect(server.received).toEqual(['GET /one', 'GET /two']);
    });

    it('sends a POST on a live connection after the server closed the pooled one', async () => {
        const { server, executor } = await setup();
        await executor.execute({ url: `${server.url}/warm`, method: 'GET', headers: {} });
        server.dropIdleConnections();
        blockEventLoop(100);

        const result = await executor.execute({ url: `${server.url}/create`, method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' });
        expect(result.status).toBe(200);
        expect(server.received).toEqual(['GET /warm', 'POST /create {"a":1}']);
    });

    it('recovers when several pooled connections went stale', async () => {
        const { server, executor } = await setup((_req, res) => setTimeout(() => res.end('ok'), 30));
        // Three concurrent requests leave three pooled connections.
        await Promise.all(['a', 'b', 'c'].map(p => executor.execute({ url: `${server.url}/${p}`, method: 'GET', headers: {} })));
        server.dropIdleConnections();
        blockEventLoop(100);

        const result = await executor.execute({ url: `${server.url}/after`, method: 'GET', headers: {} });
        expect(result.status).toBe(200);
    });

    it('does not retry when the server drops a fresh connection', async () => {
        const { server, executor } = await setup(req => req.socket.destroy());
        const result = await executor.execute({ url: `${server.url}/drop`, method: 'GET', headers: {} });
        expect(result.success).toBe(false);
        expect(result.status).toBe(0);
        expect(server.received).toEqual(['GET /drop']);
    });

    it('does not retry when the server drops a reused connection after receiving the request', async () => {
        let calls = 0;
        const { server, executor } = await setup((req, res) => {
            calls++;
            if (calls === 1) return res.end('ok');
            req.socket.destroy();
        });
        await executor.execute({ url: `${server.url}/first`, method: 'GET', headers: {} });
        const result = await executor.execute({ url: `${server.url}/second`, method: 'POST', headers: {}, body: 'x' });
        expect(result.success).toBe(false);
        // The server saw the POST once. A blind retry would have sent it twice.
        expect(server.received).toEqual(['GET /first', 'POST /second x']);
    });
});

describe('NodeHttpExecutor and NTLM', () => {
    it('refuses an NTLM request instead of sending it without its credentials', async () => {
        const server = await startServer();
        const executor = new NodeHttpExecutor();
        try {
            const result = await executor.execute({
                url: `${server.url}/intranet`, method: 'GET', headers: {},
                ntlm: { username: 'alice', password: 'S3cret', domain: 'CORP' },
            });
            expect(result.success).toBe(false);
            expect(result.error).toMatch(/NTLM/);
            expect(server.received).toEqual([]);
        } finally {
            executor.destroy();
            await server.close();
        }
    });
});
