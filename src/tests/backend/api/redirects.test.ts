/**
 * Credentials stay with the origin the user addressed when a response
 * redirects elsewhere, and an assistant-influenced request doesn't follow
 * such a redirect at all.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NodeHttpExecutor } from '@/backend/api/nodeHttpExecutor';
import { ApiRequestRunner } from '@shared/api/apiRequestRunner';
import { ApiRequest } from '@shared/models/api/apiRequest';
import { ApiKeyAuthConfig } from '@shared/authentication/authConfig';
import { ValueOrVariable } from '@shared/common/valueOrVariable';
import { inProcessScripts } from '@shared/scripting/scriptRunner';

const credentials = {
    Authorization: 'Bearer token-1234',
    'Proxy-Authorization': 'Basic cHJveHk6cHc=',
    'X-API-Key': 'key-1234',
    'X-Session-Id': 'session-1234',
    'X-Partner': 'partner-1234',
};

let origin: { url: string; close(): void };
let elsewhere: { url: string; close(): void; seen: http.IncomingHttpHeaders[] };
const executor = new NodeHttpExecutor();

async function listen(handler: http.RequestListener) {
    const server = http.createServer(handler);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

beforeAll(async () => {
    const seen: http.IncomingHttpHeaders[] = [];
    elsewhere = { ...await listen((req, res) => { seen.push(req.headers); res.end('elsewhere'); }), seen };
    origin = await listen((req, res) => {
        if (req.url === '/same') return void res.writeHead(302, { Location: '/landing' }).end();
        if (req.url === '/landing') return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(req.headers));
        res.writeHead(307, { Location: `${elsewhere.url}/landing` }).end();
    });
});

afterAll(() => {
    origin.close();
    elsewhere.close();
    executor.destroy();
});

describe('a redirect to another origin', () => {
    it('drops every credential header', async () => {
        const response = await executor.execute({
            url: `${origin.url}/away`, method: 'GET',
            headers: { ...credentials, Accept: 'text/plain' },
            credentialHeaders: ['X-Partner'],
        });

        expect(response.status).toBe(200);
        expect(response.data).toBe('elsewhere');
        const headers = elsewhere.seen.at(-1)!;
        expect(headers.accept).toBe('text/plain');
        for (const name of Object.keys(credentials)) expect(headers).not.toHaveProperty(name.toLowerCase());
    });

    it('is returned instead of followed when only same-origin redirects are allowed', async () => {
        const before = elsewhere.seen.length;
        const response = await executor.execute({
            url: `${origin.url}/away`, method: 'GET', headers: credentials, sameOriginRedirectsOnly: true,
        });

        expect(response.status).toBe(307);
        expect(response.headers.location).toBe(`${elsewhere.url}/landing`);
        expect(elsewhere.seen.length).toBe(before);
    });

    it('is not followed for a request the assistant influenced', async () => {
        const before = elsewhere.seen.length;
        const request = new ApiRequest();
        request.URL = `${origin.url}/away`;
        request.Auth = new ApiKeyAuthConfig(ValueOrVariable.fromValue('partner-1234'), ValueOrVariable.fromValue('X-Partner'));
        const response = await new ApiRequestRunner(executor, inProcessScripts).run(request, undefined, { beforeSend: () => undefined });

        expect(response.status).toBe(307);
        expect(elsewhere.seen.length).toBe(before);
    });
});

describe('a redirect on the same origin', () => {
    it('keeps the credentials and is followed when only same-origin redirects are allowed', async () => {
        const response = await executor.execute({
            url: `${origin.url}/same`, method: 'GET', headers: credentials, sameOriginRedirectsOnly: true,
        });

        expect(response.status).toBe(200);
        expect(response.data).toMatchObject({ authorization: 'Bearer token-1234', 'x-api-key': 'key-1234' });
    });
});
