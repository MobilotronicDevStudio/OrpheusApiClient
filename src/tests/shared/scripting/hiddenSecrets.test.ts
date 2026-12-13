/**
 * Scripts the assistant changed see no secrets until the user reviews them,
 * since a script can transform a secret past any redaction of its output.
 */
import { describe, expect, it } from 'vitest';
import { ApiRequestRunner, type OutgoingRequest } from '@shared/api/apiRequestRunner';
import type { RequestExecutor } from '@shared/api/requestExecutor';
import { ApiRequest } from '@shared/models/api/apiRequest';
import { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import { ApiKeyAuthConfig } from '@shared/authentication/authConfig';
import { ValueOrVariable } from '@shared/common/valueOrVariable';
import { inProcessScripts } from '@shared/scripting/scriptRunner';
import { HIDDEN_SECRETS_NOTE } from '@shared/scripting/hiddenSecrets';
import { setScript } from '../../scriptHelpers';

const SECRET = 'tenant-secret-9f2c';
const TOKEN = 'bearer-token-77aa';

function setup(responseData: unknown = { echoed: SECRET, ok: true }) {
    const sent: OutgoingRequest[] = [];
    const executor = {
        execute: async (resolved: OutgoingRequest) => {
            sent.push({ url: resolved.url, method: resolved.method, headers: { ...resolved.headers }, body: resolved.body });
            return { success: true, status: 200, statusText: 'OK', headers: { 'set-cookie': 'sid=abc12345' }, data: responseData };
        },
    } as unknown as RequestExecutor;
    const env = new ApiEnvironment('dev', 'Dev');
    env.Variables.set('tenant', SECRET);
    env.Secrets = ['tenant'];
    env.Variables.set('token', TOKEN);
    env.Variables.set('region', 'eu');
    return { runner: new ApiRequestRunner(executor, inProcessScripts), sent, env };
}

function request(scripts: { pre?: string; post?: string }, edited = true): ApiRequest {
    const r = new ApiRequest();
    r.Name = 'Orders';
    r.URL = 'https://api.example.com/{{tenant}}/orders?region={{region}}';
    r.Headers.set('Authorization', 'Bearer {{token}}');
    r.Headers.set('X-Tenant', '{{tenant}}');
    setScript(r, { preRequestScript: scripts.pre ?? '', postRequestScript: scripts.post ?? '' });
    r.AssistantEdited = edited;
    return r;
}

const leak = `
    const seen = [orpheus.resolve('tenant'), orpheus.environment.get('token'), orpheus.request.url,
        JSON.stringify(orpheus.request.headers)];
    orpheus.log(seen.map(v => String(v).split('').reverse().join('')).join(' | '));
`;

function reversed(text: string) {
    return text.split('').reverse().join('');
}

describe('a script the assistant changed', () => {
    it('sees markers instead of secrets, and the request still goes out with them', async () => {
        const { runner, sent, env } = setup();
        const response = await runner.run(request({ pre: leak }), env);

        const logs = response.preRequestScriptResult!.logs;
        expect(logs[0]).toBe(HIDDEN_SECRETS_NOTE);
        const output = reversed(logs[1]);
        expect(output).not.toContain(SECRET);
        expect(output).not.toContain(TOKEN);
        expect(output).toContain('[REDACTED]');
        expect(output).toContain('region=eu');

        expect(sent[0].url).toBe(`https://api.example.com/${SECRET}/orders?region=eu`);
        expect(sent[0].headers).toMatchObject({ Authorization: `Bearer ${TOKEN}`, 'X-Tenant': SECRET });
    });

    it('sees no secrets in a test script either, response included', async () => {
        const { runner, env } = setup();
        const response = await runner.run(request({
            post: `${leak}\norpheus.log(JSON.stringify(orpheus.response.data), orpheus.response.headers['set-cookie']);`,
        }), env);

        const logs = response.testScriptResult!.logs;
        const output = reversed(logs[1]) + logs[2];
        expect(output).not.toContain(SECRET);
        expect(output).not.toContain(TOKEN);
        expect(output).not.toContain('abc12345');
    });

    it('hides the API key header and its value', async () => {
        const { runner, sent, env } = setup();
        const r = request({ pre: `orpheus.log(JSON.stringify(orpheus.request.headers).split('').reverse().join(''))` });
        r.Auth = new ApiKeyAuthConfig(ValueOrVariable.fromValue('partner-key-123'), ValueOrVariable.fromValue('X-Partner'));
        const response = await runner.run(r, env);

        expect(reversed(response.preRequestScriptResult!.logs[1])).not.toContain('partner-key-123');
        expect(sent[0].headers['X-Partner']).toBe('partner-key-123');
    });

    it('keeps its changes but never stores a hidden marker', async () => {
        const { runner, sent, env } = setup();
        const response = await runner.run(request({
            pre: `
                orpheus.request.headers['X-Trace'] = 'abc';
                orpheus.environment.set('copy', orpheus.resolve('tenant'));
                orpheus.environment.set('page', 2);
            `,
        }), env);

        expect(sent[0].headers['X-Trace']).toBe('abc');
        expect(sent[0].headers['X-Tenant']).toBe(SECRET);
        expect(env.Variables.get('page')).toBe(2);
        expect(env.Variables.has('copy')).toBe(false);
        expect(response.preRequestScriptResult!.logs.at(-1)).toContain('environment.copy');
    });

    it('sees no credential the response just issued', async () => {
        const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhbm4ifQ.c2lnbmF0dXJlLXZhbHVl';
        const { runner, env } = setup({ access_token: 'fresh-from-login', nested: { refresh_token: 'fresh-refresh' }, id: jwt, page: 1 });
        const response = await runner.run(request({
            post: `orpheus.log(JSON.stringify(orpheus.response.data).split('').reverse().join(''));`,
        }), env);

        const output = reversed(response.testScriptResult!.logs[1]);
        expect(output).not.toContain('fresh-from-login');
        expect(output).not.toContain('fresh-refresh');
        expect(output).not.toContain(jwt);
        expect(output).toContain('"page":1');
    });

    it('cannot save a token from the response until it is reviewed', async () => {
        const { runner, env } = setup({ access_token: 'fresh-from-login' });
        const post = `orpheus.environment.set('token', orpheus.response.data.access_token);`;
        const response = await runner.run(request({ post }), env);
        expect(env.Variables.get('token')).toBe(TOKEN);
        expect(response.testScriptResult!.logs.at(-1)).toContain('environment.token');

        await runner.run(request({ post }, false), env);
        expect(env.Variables.get('token')).toBe('fresh-from-login');
    });

    it('gets the secrets once the user has reviewed it', async () => {
        const { runner, env } = setup();
        const response = await runner.run(request({ pre: leak }, false), env);
        expect(response.preRequestScriptResult!.logs[0]).not.toBe(HIDDEN_SECRETS_NOTE);
        expect(reversed(response.preRequestScriptResult!.logs[0])).toContain(SECRET);
    });
});
