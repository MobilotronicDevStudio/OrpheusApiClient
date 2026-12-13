/**
 * How pre-request scripts and variables combine: a variable a script sets is
 * used by this request's placeholders, and what the script changed directly
 * on orpheus.request still wins.
 */
import { describe, expect, it } from 'vitest';
import { ApiRequestRunner, type OutgoingRequest } from '@shared/api/apiRequestRunner';
import { applyScriptChanges } from '@shared/scripting/requestScripts';
import type { RequestExecutor } from '@shared/api/requestExecutor';
import { ApiRequest } from '@shared/models/api/apiRequest';
import { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import { setScript } from '../../scriptHelpers';
import { inProcessScripts } from '@shared/scripting/scriptRunner';
import { isScriptJob } from '@/backend/scripting/scriptHost';
import { testScripts } from '../../setup/testScripts';
import type { ScriptExecutor } from '@shared/scripting/scriptContext';
import { reactive } from 'vue';

function setup() {
    const sent: OutgoingRequest[] = [];
    const executor = {
        execute: async (resolved: OutgoingRequest) => {
            sent.push({ url: resolved.url, method: resolved.method, headers: { ...resolved.headers }, body: resolved.body });
            return { success: true, status: 200, statusText: 'OK', headers: {} };
        },
    } as unknown as RequestExecutor;
    const env = new ApiEnvironment('dev', 'Dev');
    env.Variables.set('base', 'https://api.example.com');
    env.Variables.set('token', 'old-token');
    return { runner: new ApiRequestRunner(executor, inProcessScripts), sent, env };
}

function request(script: string): ApiRequest {
    const r = new ApiRequest();
    r.Name = 'Me';
    r.URL = '{{base}}/me?v={{version}}';
    r.Headers.set('Authorization', 'Bearer {{token}}');
    r.Headers.set('Accept', 'application/json');
    setScript(r, { preRequestScript: script });
    return r;
}

describe('pre-request scripts and placeholders', () => {
    it('use a variable the script just set in this request', async () => {
        const { runner, sent, env } = setup();
        const response = await runner.run(request(`
            orpheus.environment.set('token', 'fresh-token');
            orpheus.variables.set('version', 2);
        `), env);

        expect(response.success).toBe(true);
        expect(sent[0].url).toBe('https://api.example.com/me?v=2');
        expect(sent[0].headers.Authorization).toBe('Bearer fresh-token');
        expect(env.Variables.get('token')).toBe('fresh-token');
    });

    it('keep what the script changed directly on orpheus.request', async () => {
        const { runner, sent, env } = setup();
        await runner.run(request(`
            orpheus.environment.set('token', 'fresh-token');
            orpheus.request.headers['X-Trace'] = 'abc';
            orpheus.request.headers.Accept = 'text/plain';
            orpheus.request.method = 'POST';
            orpheus.request.body = '{}';
        `), env);

        expect(sent[0]).toMatchObject({
            method: 'POST',
            body: '{}',
            headers: { Authorization: 'Bearer fresh-token', Accept: 'text/plain', 'X-Trace': 'abc' },
        });
    });

    it('let a direct change win over a re-resolved placeholder', async () => {
        const { runner, sent, env } = setup();
        await runner.run(request(`
            orpheus.environment.set('token', 'fresh-token');
            orpheus.request.headers.Authorization = 'Basic xyz';
            orpheus.request.url = 'https://other.example.com/x';
        `), env);

        expect(sent[0].headers.Authorization).toBe('Basic xyz');
        expect(sent[0].url).toBe('https://other.example.com/x');
    });

    it('drop a header the script deleted', async () => {
        const { runner, sent, env } = setup();
        await runner.run(request(`
            orpheus.environment.set('token', 'fresh-token');
            delete orpheus.request.headers.Accept;
        `), env);

        expect(sent[0].headers).not.toHaveProperty('Accept');
        expect(sent[0].headers.Authorization).toBe('Bearer fresh-token');
    });

    it('leave the request as resolved when the script sets nothing', async () => {
        const { runner, sent, env } = setup();
        await runner.run(request(`orpheus.log('hi');`), env);
        expect(sent[0].headers.Authorization).toBe('Bearer old-token');
    });

    it('report variables the script marked secret', async () => {
        const { runner, env } = setup();
        const response = await runner.run(request(`orpheus.environment.set('token', 'fresh-token', { secret: true });`), env);
        expect(response.secretVariables).toEqual({ environment: ['token'] });
        expect(response.dirtyScopes).toContain('environment');
    });
});

describe('applyScriptChanges', () => {
    const before = { url: 'u1', method: 'GET', headers: { A: '1', B: '2' }, body: undefined };

    it('takes resolved values where the script changed nothing', () => {
        const resolved = { url: 'u2', method: 'GET', headers: { A: 'fresh', B: '2' } };
        applyScriptChanges(resolved, before, { ...before, headers: { ...before.headers } });
        expect(resolved).toEqual({ url: 'u2', method: 'GET', headers: { A: 'fresh', B: '2' } });
    });

    it('takes the script\'s values where it changed something', () => {
        const resolved = { url: 'u2', method: 'GET', headers: { A: 'fresh', B: '2' } };
        applyScriptChanges(resolved, before, { url: 'u3', method: 'PUT', headers: { A: 'mine', C: '3' }, body: 'b' });
        expect(resolved).toEqual({ url: 'u3', method: 'PUT', headers: { A: 'mine', C: '3' }, body: 'b' });
    });
});

describe('scripts on a worker', () => {
    it('run through the executor the runner was given', async () => {
        const { sent, env } = setup();
        const runner = new ApiRequestRunner(
            { execute: async (resolved: OutgoingRequest) => (sent.push(resolved), { success: true, status: 201, statusText: 'Created', headers: {} }) } as unknown as RequestExecutor,
            testScripts,
        );
        const r = request(`orpheus.environment.set('token', 'fresh-token', { secret: true }); orpheus.variables.set('version', 3);`);
        setScript(r, { preRequestScript: r.RequestScript.preRequestScript, postRequestScript: `orpheus.test('created', () => orpheus.expect(orpheus.response.status).toBe(201));` });

        const response = await runner.run(r, env);

        expect(response.success).toBe(true);
        expect(sent[0].url).toBe('https://api.example.com/me?v=3');
        expect(sent[0].headers.Authorization).toBe('Bearer fresh-token');
        expect(env.Variables.get('token')).toBe('fresh-token');
        expect(response.secretVariables).toEqual({ environment: ['token'] });
        expect(response.testScriptResult?.tests).toEqual([{ name: 'created', passed: true }]);
    });
});

describe('scripts from the window', () => {
    it('survive being copied to the main process and back', async () => {
        const { sent, env } = setup();
        const windowEnv = reactive(env);
        // What Electron's IPC does to the job on the way out and the result on the way back.
        const overIpc: ScriptExecutor = {
            run: async job => {
                const received = structuredClone(job);
                expect(isScriptJob(received)).toBe(true);
                return structuredClone(await testScripts.run(received));
            },
        };
        const runner = new ApiRequestRunner(
            { execute: async (resolved: OutgoingRequest) => (sent.push(resolved), { success: true, status: 200, statusText: 'OK', data: { items: [1] }, headers: { 'content-type': 'application/json' } }) } as unknown as RequestExecutor,
            overIpc,
        );
        const r = request(`orpheus.environment.set('token', 'fresh-token'); orpheus.variables.set('version', 4);`);
        setScript(r, { preRequestScript: r.RequestScript.preRequestScript, postRequestScript: `orpheus.test('has items', () => orpheus.expect(orpheus.response.data.items).toContain(1));` });

        const response = await runner.run(r, windowEnv);

        expect(response.success).toBe(true);
        expect(sent[0].url).toBe('https://api.example.com/me?v=4');
        expect(sent[0].headers.Authorization).toBe('Bearer fresh-token');
        expect(windowEnv.Variables.get('token')).toBe('fresh-token');
        expect(response.testScriptResult?.tests).toEqual([{ name: 'has items', passed: true }]);
    });
});
