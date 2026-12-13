import { describe, expect, it } from 'vitest';
import { runPreRequestScript, runTestScript } from '@shared/scripting/requestScripts';
import { inProcessScripts } from '@shared/scripting/scriptRunner';
import { VariableScopes } from '@shared/api/variableScopes';
import { Dictionary } from '@shared/common/dictionary';
import type { ScriptRequest, ScriptResponse } from '@shared/scripting/scriptContext';

type Scope = 'request' | 'environment' | 'collection' | 'globals';

/** Builds scopes from plain records. The records stay live, so writes show up in them. */
function scopesOf(records: Partial<Record<Scope, Record<string, unknown>>>): VariableScopes {
    const sources: Partial<Record<Scope, Dictionary<string, unknown>>> = {};
    for (const [name, items] of Object.entries(records) as [Scope, Record<string, unknown>][]) {
        const dictionary = new Dictionary<string, unknown>();
        dictionary.items = items;
        sources[name] = dictionary;
    }
    return new VariableScopes(sources);
}

const request = (): ScriptRequest => ({ url: 'https://api.test/items', method: 'GET', headers: { Accept: 'application/json' } });
const response = (): ScriptResponse => ({
    status: 200,
    statusText: 'OK',
    data: { items: [1, 2, 3], name: 'orpheus' },
    headers: { 'content-type': 'application/json' },
    durationMs: 12,
});
const pre = (script: string, scopes = scopesOf({ environment: { token: 'secret-token' } })) =>
    runPreRequestScript(script, request(), scopes, inProcessScripts);

describe('script sandbox isolation', () => {
    // Each probe logs what it reached. None may reach anything of the host.
    const probes: Record<string, string> = {
        'Function via the prototype chain': `orpheus.log(String([].constructor.constructor('return typeof process')()))`,
        'the global object via Function': `
            const g = [].constructor.constructor('return this')();
            orpheus.log(typeof g.process, typeof g.fetch, typeof g.require, typeof g.window, typeof g.orpheus)`,
        'globalThis': `orpheus.log(typeof globalThis.process, typeof globalThis.fetch, typeof globalThis.document)`,
        'host functions through the helper': `orpheus.log(String(orpheus.log.constructor('return typeof process')()))`,
        'host functions through a scope accessor': `orpheus.log(String(orpheus.environment.get.constructor('return typeof require')()))`,
        'eval': `orpheus.log(String(eval('typeof process')))`,
        'dynamic import': `return import('fs').then(() => orpheus.log('imported'), () => orpheus.log('blocked'))`,
    };

    for (const [name, script] of Object.entries(probes)) {
        it(`blocks ${name}`, async () => {
            const result = await pre(script);
            expect(result.logs.join(' ')).not.toMatch(/object|function|imported/);
        });
    }

    it('cannot change the host realm', async () => {
        await pre('Object.prototype.polluted = true; Array.prototype.push = null; JSON.parse = null;');
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(typeof [].push).toBe('function');
        expect(JSON.parse('1')).toBe(1);
    });

    it('stops an endless loop', async () => {
        const started = Date.now();
        const result = await pre('while (true) {}');
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/stopped after/);
        expect(Date.now() - started).toBeLessThan(15_000);
    }, 20_000);

    it('fails a script that exhausts memory', async () => {
        const result = await pre(`const parts = []; while (true) parts.push('x'.repeat(1 << 20) + parts.length);`);
        expect(result.success).toBe(false);
        expect(result.error).toBe('The script ran out of memory.');
    }, 20_000);

    it('fails a script that exhausts memory with small objects', async () => {
        const result = await pre(`const parts = []; while (true) parts.push({ a: parts.length, b: [parts.length] });`);
        expect(result.success).toBe(false);
        expect(result.error).toBe('The script ran out of memory.');
    }, 20_000);

    it('caps the memory a script can use', async () => {
        const result = await pre(`
            const parts = [];
            try { while (true) parts.push('x'.repeat(1 << 20) + parts.length); } catch {}
            const megabytes = parts.length;
            parts.length = 0;
            orpheus.log(String(megabytes));`);
        expect(result.success).toBe(true);
        // About 256 MB; without the cap it reached the engine's 2 GB maximum.
        expect(Number(result.logs[0])).toBeGreaterThan(100);
        expect(Number(result.logs[0])).toBeLessThan(300);
    }, 20_000);

    it('fails deep recursion', async () => {
        const result = await pre('const f = () => f() + 1; f();');
        expect(result.success).toBe(false);
    });

    it('still works after a failed script', async () => {
        await pre('while (true) {}');
        expect((await pre(`orpheus.log('fine')`)).logs).toEqual(['fine']);
    }, 20_000);
});

describe('script helper', () => {
    it('lets a pre-request script change the request', async () => {
        const req = request();
        const result = await runPreRequestScript(`
            orpheus.request.headers['X-Token'] = orpheus.resolve('token');
            orpheus.request.url += '?page=2';
            orpheus.request.method = 'POST';
            orpheus.request.body = JSON.stringify({ a: 1 });`,
            req,
            scopesOf({ environment: { token: 'abc' } }),
            inProcessScripts,
        );
        expect(result.success).toBe(true);
        expect(req).toEqual({
            url: 'https://api.test/items?page=2',
            method: 'POST',
            headers: { Accept: 'application/json', 'X-Token': 'abc' },
            body: '{"a":1}',
        });
    });

    it('reads and writes every variable scope', async () => {
        const sources = { request: {}, environment: { env: 'e' }, collection: { col: 'c' }, globals: { glob: { nested: [1] } } };
        const scopes = scopesOf(sources);
        const result = await pre(`
            orpheus.log(orpheus.environment.get('env'), orpheus.collectionVariables.get('col'), orpheus.globals.get('glob'));
            orpheus.log(String(orpheus.environment.has('env')), String(orpheus.environment.has('missing')), String(orpheus.environment.get('missing')));
            orpheus.variables.set('id', 42);
            orpheus.environment.set('obj', { a: [1, 2] });
            orpheus.collectionVariables.unset('col');
            orpheus.globals.set('glob', 'replaced');
        `, scopes);
        expect(result.success).toBe(true);
        expect(result.logs).toEqual(['e c {"nested":[1]}', 'true false undefined']);
        expect(sources).toEqual({ request: { id: 42 }, environment: { env: 'e', obj: { a: [1, 2] } }, collection: {}, globals: { glob: 'replaced' } });
        expect(scopes.dirtyScopes()).toEqual(expect.arrayContaining(['request', 'environment', 'collection', 'globals']));
    });

    it('runs tests and matchers against the response', async () => {
        const result = await runTestScript(`
            orpheus.test('status', () => orpheus.expect(orpheus.response.status).toBe(200));
            orpheus.test('body', () => {
                orpheus.expect(orpheus.response.data).toHaveProperty('items');
                orpheus.expect(orpheus.response.data.items).toEqual([1, 2, 3]);
                orpheus.expect(orpheus.response.data.items).toContain(2);
                orpheus.expect(orpheus.response.data.name).toMatch(/^orph/);
                orpheus.expect(orpheus.response.data.missing).toBeNullish();
                orpheus.expect(orpheus.response.durationMs).toBeLessThan(100);
                orpheus.expect(orpheus.response.headers['content-type']).not.toContain('xml');
            });
            orpheus.test('fails', () => orpheus.expect(orpheus.response.status).toBeGreaterThan(299));
            orpheus.test('also runs', () => orpheus.expect(true).toBeTruthy());
        `, request(), response(), new VariableScopes(), inProcessScripts);
        expect(result.success).toBe(false);
        expect(result.error).toBe('Test failed: fails');
        expect(result.tests).toEqual([
            { name: 'status', passed: true },
            { name: 'body', passed: true },
            { name: 'fails', passed: false, error: 'Expected: 200 to be greater than 299' },
            { name: 'also runs', passed: true },
        ]);
    });

    it('keeps changes to the response inside the sandbox', async () => {
        const res = response();
        const result = await runTestScript('orpheus.response.data.items.reverse(); orpheus.response.status = 500;', request(), res, new VariableScopes(), inProcessScripts);
        expect(result.success).toBe(true);
        expect(res.status).toBe(200);
        expect(res.data).toEqual({ items: [1, 2, 3], name: 'orpheus' });
    });

    it('logs strings as they are and other values as JSON', async () => {
        const result = await pre(`orpheus.log('a', 1, { b: true }, [null])`);
        expect(result.logs).toEqual(['a 1 {"b":true} [null]']);
    });

    it('settles a returned promise', async () => {
        const scopes = scopesOf({ request: {} });
        const result = await pre(`return Promise.resolve().then(() => orpheus.variables.set('later', 'yes'));`, scopes);
        expect(result.success).toBe(true);
        expect(scopes.get('later')).toBe('yes');
    });

    it('reports a rejected promise', async () => {
        const result = await pre(`return Promise.reject(new Error('nope'));`);
        expect(result).toMatchObject({ success: false, error: 'nope' });
    });

    it('reports a thrown error with its line in the script', async () => {
        const result = await pre(`const a = 1;\nconst b = 2;\nthrow new Error('boom');`);
        expect(result).toMatchObject({ success: false, error: 'boom', errorLine: 3 });
    });

    it('reports a syntax error', async () => {
        const result = await pre('const = ;');
        expect(result.success).toBe(false);
        expect(result.error).toBeTruthy();
    });

    it('runs in strict mode', async () => {
        const result = await pre('undeclared = 1;');
        expect(result.success).toBe(false);
    });

    it('says so when a write has no scope to land in', async () => {
        const result = await pre(`orpheus.environment.set('token', 'x'); orpheus.collectionVariables.set('id', 1);`, scopesOf({ request: {} }));
        expect(result.success).toBe(true);
        expect(result.logs).toEqual([
            'orpheus.environment.set("token") was ignored: no environment is active.',
            'orpheus.collectionVariables.set("id") was ignored: this request is not part of a collection.',
        ]);
    });

    it('marks a variable secret when asked', async () => {
        const scopes = scopesOf({ environment: {} });
        const result = await pre(`orpheus.environment.set('token', 'abc', { secret: true }); orpheus.environment.set('plain', 1);`, scopes);
        expect(result.success).toBe(true);
        expect(scopes.getIn('environment', 'token')).toBe('abc');
        expect(scopes.secretsMarked()).toEqual({ environment: ['token'] });
    });

    it('keeps tests and request changes made before an error', async () => {
        const req = request();
        const result = await runPreRequestScript(`orpheus.request.headers.A = '1'; orpheus.test('ok', () => {}); null.x;`, req, new VariableScopes(), inProcessScripts);
        expect(result.success).toBe(false);
        expect(result.tests).toEqual([{ name: 'ok', passed: true }]);
        expect(req.headers.A).toBe('1');
    });
});
