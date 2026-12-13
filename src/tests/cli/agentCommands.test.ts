/**
 * The commands coding agents use: list, requests, show, send, check,
 * agent-guide, and run's JSON output. Requests go to the storefront sample's
 * mock API, and to a server here for a large body.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Cli } from '@/cli/cli';
import type { CliIo } from '@/cli/cliCommand';
import { ApiCollection } from '@shared/models/api/apiCollection';
import { ApiRequest } from '@shared/models/api/apiRequest';
import { setScript } from '../scriptHelpers';
import { startMockApi } from '../mockApi';
import { testScripts } from '../setup/testScripts';

const storefront = path.resolve('samples/storefront/Storefront API.json');
const storefrontEnv = path.resolve('samples/storefront/Local environment.postman.json');
const ledger = path.resolve('samples/ledger/Ledger API.json');
/** The storefront environment's token, which nothing may print. */
const TOKEN = (JSON.parse(fs.readFileSync(storefrontEnv, 'utf8')).values as { key: string; value: string }[])
    .find(entry => entry.key === 'token')!.value;

let mock: Awaited<ReturnType<typeof startMockApi>>;
let large: http.Server;
let largeUrl: string;
let dir: string;
let env: string[];

beforeAll(async () => {
    mock = await startMockApi();
    env = ['-e', storefrontEnv, '--env-var', `baseUrl=${mock.url}`];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orpheus-agent-'));
    // A body well past what is printed whole.
    large = http.createServer((_request, response) => {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ items: Array.from({ length: 2000 }, (_, i) => ({ id: i, name: `item ${i}`, note: 'x'.repeat(20) })) }));
    });
    await new Promise<void>(resolve => large.listen(0, '127.0.0.1', resolve));
    largeUrl = `http://127.0.0.1:${(large.address() as AddressInfo).port}`;
});

afterAll(async () => {
    mock.stop();
    await new Promise(resolve => large.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
});

async function cli(args: string[], cwd = dir) {
    let out = '';
    let err = '';
    const io: CliIo = { out: text => (out += text), err: text => (err += text), color: false, cwd, scripts: testScripts };
    const code = await new Cli(io).run(args);
    return { code, out, err };
}

async function json(args: string[], cwd = dir) {
    const result = await cli([...args, '--json'], cwd);
    return { ...result, data: JSON.parse(result.out) };
}

function write(name: string, content: string | object): string {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
}

/** A collection of one request, with the scripts given. */
function oneRequest(name: string, url: string, scripts: { pre?: string; post?: string } = {}): string {
    const collection = new ApiCollection('One', 'col-one');
    const request = new ApiRequest();
    request.Name = 'Only';
    request.URL = url;
    setScript(request, { preRequestScript: scripts.pre ?? '', postRequestScript: scripts.post ?? '' });
    collection.Requests.push(request);
    return write(name, collection.toJSONString());
}

describe('orpheus help', () => {
    it('lists the new commands, and each has its own help', async () => {
        const { out } = await cli(['help']);
        for (const command of ['list', 'requests', 'show', 'send', 'check', 'agent-guide']) expect(out).toContain(`  ${command}`);
        for (const command of ['list', 'requests', 'show', 'send', 'check']) {
            expect((await cli([command, '--help'])).out).toContain(`Usage: orpheus ${command}`);
        }
    });
});

describe('orpheus list', () => {
    it('finds collections, environments and globals, by name only, and says which files it can\'t use', async () => {
        const project = path.join(dir, 'project');
        fs.mkdirSync(project, { recursive: true });
        fs.copyFileSync(storefront, path.join(project, 'storefront.json'));
        fs.copyFileSync(storefrontEnv, path.join(project, 'local.postman.json'));
        fs.writeFileSync(path.join(project, 'globals.yaml'), 'Variables:\n  region: eu\n  apiKey: k-12345678\n');
        fs.writeFileSync(path.join(project, 'postman.json'), JSON.stringify({ info: { schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] }));
        fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'app', version: '1.0.0' }));
        fs.writeFileSync(path.join(project, 'tsconfig.json'), '{ // comments\n "compilerOptions": {} }');
        fs.mkdirSync(path.join(project, 'node_modules', 'dep'), { recursive: true });
        fs.copyFileSync(storefront, path.join(project, 'node_modules', 'dep', 'hidden.json'));
        fs.mkdirSync(path.join(project, '.git'), { recursive: true });
        fs.copyFileSync(storefront, path.join(project, '.git', 'hidden.json'));

        const { code, data, out } = await json(['list', 'project']);
        expect(code).toBe(0);
        expect(data.collections).toEqual([expect.objectContaining({ file: 'storefront.json', name: 'Storefront API', requests: 13, plans: [], suites: [] })]);
        expect(data.environments).toEqual([expect.objectContaining({ file: 'local.postman.json', name: 'Local', secretVariables: ['token'] })]);
        expect(data.globals).toEqual([{ file: 'globals.yaml', variables: ['region', 'apiKey'], secretVariables: ['apiKey'] }]);
        expect(data.skipped).toEqual([{ file: 'postman.json', reason: expect.stringContaining('Postman collection') }]);
        expect(out).not.toContain(TOKEN);
        expect(out).not.toContain('k-12345678');

        const text = await cli(['list'], project);
        expect(text.out).toContain('Storefront API  storefront.json');
        expect(text.out).toContain('(secret: token)');
    });

    it('says so when a folder holds nothing of Orpheus\'s, and refuses a missing folder', async () => {
        fs.mkdirSync(path.join(dir, 'empty'), { recursive: true });
        expect((await cli(['list', 'empty'])).out).toContain('No Orpheus collections');
        expect(await cli(['list', 'nowhere'])).toMatchObject({ code: 2, err: expect.stringContaining('is not a folder') });
    });
});

describe('orpheus requests', () => {
    it('lists every request with the address the other commands take', async () => {
        const { code, data } = await json(['requests', storefront]);
        expect(code).toBe(0);
        expect(data.requests).toHaveLength(13);
        expect(data.requests[2]).toEqual({ address: 'Orders/Get order', method: 'GET', url: '{{baseUrl}}/{{apiVersion}}/orders/{{orderId}}' });
    });

    it('shows ids only when the file stores them, and lists one folder', async () => {
        const { data } = await json(['requests', ledger]);
        expect(data.requests.every((r: { id?: string }) => r.id)).toBe(true);
        const orders = await cli(['requests', storefront, '--folder', 'Orders']);
        expect(orders.out.trim().split('\n')).toHaveLength(4);
        expect(await cli(['requests', storefront, '--folder', 'Nope'])).toMatchObject({ code: 2, err: expect.stringContaining('no folder "Nope"') });
    });

    it('numbers requests that share a path', async () => {
        const collection = new ApiCollection('Twins', 'col-twins');
        for (const url of ['https://a.example', 'https://b.example']) {
            const request = new ApiRequest();
            request.Name = 'Ping';
            request.URL = url;
            collection.Requests.push(request);
        }
        const file = write('twins.json', collection.toJSONString());
        const { data } = await json(['requests', file]);
        expect(data.requests.map((r: { address: string }) => r.address)).toEqual(['Ping#1', 'Ping#2']);
        const ambiguous = await cli(['show', file, 'Ping']);
        expect(ambiguous).toMatchObject({ code: 2, err: expect.stringContaining('More than one request is at "Ping"') });
        expect((await json(['show', file, 'Ping#2'])).data.url).toBe('https://b.example/');
    });
});

describe('orpheus show', () => {
    it('shows a request by its address, any case, or by its stored id', async () => {
        const { code, data } = await json(['show', storefront, 'orders/get ORDER']);
        expect(code).toBe(0);
        expect(data).toMatchObject({ address: 'Orders/Get order', method: 'GET', url: '{{baseUrl}}/{{apiVersion}}/orders/{{orderId}}' });
        expect((await json(['show', ledger, 'ledger-transfer'])).data).toMatchObject({ id: 'ledger-transfer', name: 'Transfer' });
        expect(await cli(['show', storefront, 'Orders/Nope'])).toMatchObject({ code: 2, err: expect.stringContaining('no request "Orders/Nope"') });
    });

    it('hides credentials written in the request, and the environment\'s secrets', async () => {
        const collection = new ApiCollection('Keys', 'col-keys');
        const request = new ApiRequest();
        request.Name = 'Keyed';
        request.URL = 'https://api.example/items?api_key=abcd-1234-efgh';
        request.Headers.set('Authorization', 'Bearer literal-token-value');
        request.Headers.set('X-Note', TOKEN);
        collection.Requests.push(request);
        const file = write('keys.json', collection.toJSONString());
        const { out } = await cli(['show', file, 'Keyed', '-e', storefrontEnv]);
        expect(out).not.toContain('abcd-1234-efgh');
        expect(out).not.toContain('literal-token-value');
        expect(out).not.toContain(TOKEN);
        expect(out).toContain('[REDACTED:token]');
    });
});

describe('orpheus send', () => {
    it('sends a request as the Send button does and prints the response', async () => {
        const { code, data } = await json(['send', storefront, 'Orders/Get order', ...env]);
        expect(code).toBe(0);
        expect(data).toMatchObject({ request: 'Orders/Get order', status: 200, ok: true, body: { kind: 'json', content: { id: 'ord_1042' } } });

        const text = await cli(['send', storefront, 'Orders/Get order', ...env]);
        expect(text.out).toMatch(/^200 OK/);
        expect(text.out).toContain('"id": "ord_1042"');
    });

    it('exits with 1 when the request fails or a test does', async () => {
        const checkout = await json(['send', storefront, 'Checkout/Quote shipping', ...env]);
        expect(checkout).toMatchObject({ code: 1, data: { status: 404 } });
        const failing = oneRequest('failing.json', `${mock.url}/health`, { post: "orpheus.test('is a teapot', () => orpheus.expect(orpheus.response.status).toBe(418));" });
        const { code, data } = await json(['send', failing, 'Only']);
        expect(code).toBe(1);
        expect(data.tests).toEqual([{ name: 'is a teapot', passed: false, error: expect.any(String) }]);
    });

    it('hides the values a script marks secret, and --env-var values by the same rule as the environment', async () => {
        const file = oneRequest('secret.json', `${mock.url}/health`, {
            post: "orpheus.environment.set('session', 'sess-98765-abcdef', { secret: true }); orpheus.log('session is sess-98765-abcdef');",
        });
        const { out } = await cli(['send', file, 'Only', '--json']);
        expect(out).not.toContain('sess-98765-abcdef');
        expect(out).toContain('[REDACTED:session]');

        // A credential's name hides its value; a plain parameter, as agents pass, stays readable.
        const logged = oneRequest('logged.json', `${mock.url}/health`, {
            post: "orpheus.log('key ' + orpheus.resolve('apiToken') + ' for ' + orpheus.resolve('customerId'));",
        });
        const passed = await cli(['send', logged, 'Only', '--env-var', 'apiToken=tok-5555-9999', '--env-var', 'customerId=cus_2817']);
        expect(passed.out).not.toContain('tok-5555-9999');
        expect(passed.out).toContain('[REDACTED:apiToken] for cus_2817');

        // A name the environment marks secret is hidden, whatever it is called.
        const environment = write('marked.json', { Name: 'Marked', Variables: { customerId: 'x' }, Secrets: ['customerId'] });
        const marked = await cli(['send', storefront, 'Orders/Get order', ...env, '-e', environment, '--env-var', `baseUrl=${mock.url}`, '--env-var', 'customerId=cus_2817', '--env-var', 'orderId=ord_1042']);
        expect(marked.out).not.toContain('cus_2817');
        expect(marked.out).toContain('[REDACTED:customerId]');
        expect(marked.out).toContain('"id": "ord_1042"');
    });

    it('shortens a large body, and writes it whole with --save-bodies', async () => {
        const file = oneRequest('large.json', `${largeUrl}/items`);
        const short = await json(['send', file, 'Only']);
        expect(short.data.body).toMatchObject({ kind: 'json', truncated: true, note: expect.stringContaining('--save-bodies') });
        expect(short.data.body).not.toHaveProperty('handle');
        expect(short.out.length).toBeLessThan(20_000);

        const bodies = path.join(dir, 'bodies-send');
        const saved = await json(['send', file, 'Only', '--save-bodies', bodies]);
        expect(saved.data.body.savedTo).toBe(path.join(bodies, 'Only.json'));
        expect(JSON.parse(fs.readFileSync(saved.data.body.savedTo, 'utf8')).items).toHaveLength(2000);
    });

    it('refuses a body or script version the request doesn\'t have', async () => {
        const result = await cli(['send', storefront, 'Orders/Get order', ...env, '--body-version', 'Nope']);
        expect(result).toMatchObject({ code: 2, err: expect.stringContaining('no body version "Nope"') });
    });
});

describe('orpheus run --json', () => {
    it('prints a summary and a row per request, bodies left out unless saved', async () => {
        const { code, data, out } = await json(['run', storefront, ...env, '--folder', 'Orders']);
        expect(code).toBe(0);
        expect(data.summary).toMatchObject({ collection: 'Storefront API', total: 4, passed: 4, failed: 0, folder: 'Orders' });
        expect(data.results[0]).toMatchObject({ request: 'Orders/List open orders', status: 200, ok: true, body: { kind: 'json' } });
        expect(data.results[0].body).not.toHaveProperty('savedTo');
        expect(data.note).toContain('--save-bodies');
        expect(out).not.toContain(TOKEN);

        const bodies = path.join(dir, 'bodies-run');
        const saved = await json(['run', storefront, ...env, '--folder', 'Orders', '--save-bodies', bodies]);
        expect(fs.readdirSync(bodies)).toEqual(['001-Orders-List-open-orders.json', '002-Orders-Get-order.json', '003-Orders-Create-order.json', '004-Orders-Cancel-order.json']);
        expect(saved.data.results[1].body.savedTo).toBe(path.join(bodies, '002-Orders-Get-order.json'));
        expect(saved.data).not.toHaveProperty('note');
    });

    it('hides a value a script marks secret, with no environment given', async () => {
        const file = oneRequest('run-secret.json', `${mock.url}/health`, {
            post: "orpheus.environment.set('session', 'sess-24680-qwerty', { secret: true }); orpheus.test('logs ' + 'sess-24680-qwerty', () => {});",
        });
        const { out } = await cli(['run', file, '--json']);
        expect(out).not.toContain('sess-24680-qwerty');
        expect(out).toContain('[REDACTED:session]');
    });

    it('keeps --json apart from the console reporter, and --save-bodies needs --json', async () => {
        expect(await cli(['run', storefront, '--json', '-r', 'cli'])).toMatchObject({ code: 2, err: expect.stringContaining('not both') });
        expect(await cli(['run', storefront, '--save-bodies', 'b'])).toMatchObject({ code: 2, err: expect.stringContaining('--save-bodies needs --json') });
    });
});

describe('orpheus check', () => {
    it('passes a sound collection, warning about variables only an environment defines', async () => {
        const bare = await json(['check', storefront]);
        expect(bare.code).toBe(0);
        expect(bare.data.errors).toEqual([]);
        expect(bare.data.warnings).toContainEqual(expect.stringContaining('Nothing defines "baseUrl"'));
        expect(bare.data.warnings).toContainEqual(expect.stringContaining('No environment was given'));

        const withEnv = await json(['check', storefront, '-e', storefrontEnv]);
        expect(withEnv).toMatchObject({ code: 0, data: { errors: [], warnings: [] } });
    });

    it('fails a collection whose plans and suites lost a request', async () => {
        const data = JSON.parse(fs.readFileSync(ledger, 'utf8'));
        const remove = (container: { Requests: { Id: string }[]; Folders?: unknown[] }) => {
            container.Requests = container.Requests.filter(request => request.Id !== 'ledger-transfer');
            (container.Folders as typeof container[] | undefined)?.forEach(remove);
        };
        remove(data);
        const file = write('ledger-broken.yaml', JSON.stringify(data));
        const { code, data: findings } = await json(['check', file]);
        expect(code).toBe(1);
        expect(findings.errors).toContainEqual(expect.stringMatching(/^Plan "Happy path": 1 step whose request or folder is gone/));
        expect(findings.errors).toContainEqual(expect.stringMatching(/^Suite "Money": /));
        expect((await cli(['check', file])).out).toMatch(/^Ledger API: \d+ requests, \d+ errors?, /);
    });

    it('treats an unreadable file as a usage error', async () => {
        const file = write('broken.json', '{ "Name": "x", "Requests": [');
        expect(await cli(['check', file])).toMatchObject({ code: 2 });
    });
});

describe('orpheus agent-guide', () => {
    it('explains the commands and the rules to a coding agent', async () => {
        const { code, out } = await cli(['agent-guide']);
        expect(code).toBe(0);
        for (const command of ['orpheus list', 'orpheus requests', 'orpheus show', 'orpheus send', 'orpheus run', 'orpheus check', '--save-bodies']) {
            expect(out).toContain(command);
        }
        expect(out).toContain('[REDACTED');
    });

    it('writes the guide into a project, and keeps what the file already said', async () => {
        const project = path.join(dir, 'guide-project');
        fs.mkdirSync(project, { recursive: true });
        fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# My project\n\nUse pnpm.\n');

        const first = await cli(['agent-guide', '--write', 'AGENTS.md', '--write', 'CLAUDE.md'], project);
        expect(first.code).toBe(0);
        expect(first.out).toContain(`Created ${path.join(project, 'AGENTS.md')}`);
        expect(first.out).toContain(`Added the guide to ${path.join(project, 'CLAUDE.md')}`);
        const claude = fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8');
        expect(claude.startsWith('# My project\n\nUse pnpm.\n\n')).toBe(true);
        // Under the file's own title, one level down.
        expect(claude).toContain('\n## Using Orpheus from a coding agent\n');
        expect(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8')).toContain('\n# Using Orpheus from a coding agent\n');

        const again = await cli(['agent-guide', '--write', 'CLAUDE.md'], project);
        expect(again.out).toContain('The guide is current in');
        expect(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8')).toBe(claude);
    });

    it("won't write the guide over a folder", async () => {
        fs.mkdirSync(path.join(dir, 'AGENTS.md'), { recursive: true });
        const { code, err } = await cli(['agent-guide', '--write', 'AGENTS.md']);
        expect(code).toBe(2);
        expect(err).toContain('is not a file');
    });
});
