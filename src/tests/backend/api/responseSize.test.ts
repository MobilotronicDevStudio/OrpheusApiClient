/**
 * A response can't fill memory or freeze the app: downloads and decompressed
 * bodies stop at the request's size limit, 20 MB by default.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NodeHttpExecutor } from '@/backend/api/nodeHttpExecutor';
import { ApiRequest } from '@shared/models/api/apiRequest';
import { DEFAULT_MAX_RESPONSE_BYTES } from '@shared/types/resolvedApiRequest';

const MB = 1024 * 1024;
/** 64 MB of zeros, about 64 KB gzipped. */
const bomb = zlib.gzipSync(Buffer.alloc(64 * MB));

let server: http.Server;
let url: string;
const executor = new NodeHttpExecutor();

beforeAll(async () => {
    server = http.createServer((req, res) => {
        const size = Number(new URL(req.url!, 'http://x').searchParams.get('mb')) * MB;
        if (req.url!.startsWith('/bomb')) {
            res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' }).end(bomb);
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        // Streamed in pieces, as a large download would be.
        const piece = Buffer.alloc(MB, 1);
        let sent = 0;
        const write = () => {
            while (sent < size) {
                sent += MB;
                if (!res.write(piece)) return void res.once('drain', write);
            }
            res.end();
        };
        res.on('error', () => {});
        write();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
    server.closeAllConnections();
    server.close();
    executor.destroy();
});

describe('the response size limit', () => {
    it('is 20 MB by default', () => {
        expect(DEFAULT_MAX_RESPONSE_BYTES).toBe(20 * MB);
    });

    it('accepts a response under it', async () => {
        const response = await executor.execute({ url: `${url}/?mb=2`, method: 'GET', headers: {}, maxResponseBytes: 3 * MB });
        expect(response.status).toBe(200);
        expect(response.bodySizeBytes).toBe(2 * MB);
    });

    it('stops a download over it', async () => {
        const response = await executor.execute({ url: `${url}/?mb=30`, method: 'GET', headers: {} });
        expect(response).toMatchObject({ success: false, status: 0, statusText: 'Response Too Large' });
        expect(response.error).toBe('Response exceeded the 20 MB size limit');
    });

    it('stops a small compressed body that expands past it', async () => {
        const response = await executor.execute({ url: `${url}/bomb`, method: 'GET', headers: {}, maxResponseBytes: 10 * MB });
        expect(bomb.length).toBeLessThan(MB);
        expect(response).toMatchObject({ success: false, statusText: 'Response Too Large', error: 'Response exceeded the 10 MB size limit' });
    });

    it('decompresses a body within it', async () => {
        const response = await executor.execute({ url: `${url}/bomb`, method: 'GET', headers: {}, maxResponseBytes: 64 * MB });
        expect(response.status).toBe(200);
        expect(response.bodySizeBytes).toBe(64 * MB);
    });
});

describe('a request', () => {
    it('keeps its limit in MB, and leaves it out of the file when it uses the default', () => {
        const request = new ApiRequest();
        expect(request.toJSON()).not.toHaveProperty('MaxResponseMB');
        request.MaxResponseMB = 50;
        expect(ApiRequest.fromJSON(request.toJSONString()).MaxResponseMB).toBe(50);
    });
});
