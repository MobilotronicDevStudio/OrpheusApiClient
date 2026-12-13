import { describe, expect, it } from 'vitest';
import { ApiRequest } from '@shared/models/api/apiRequest';
import { Dictionary } from '@shared/common/dictionary';
import { VariableFlow } from '@shared/api/variableFlow';
import { setScript } from '../../scriptHelpers';

function request(options: { url?: string; headers?: Record<string, string>; body?: string; pre?: string; post?: string }): ApiRequest {
    const req = new ApiRequest();
    req.URL = options.url ?? 'https://api.test';
    for (const [key, value] of Object.entries(options.headers ?? {})) req.Headers.set(key, value);
    if (options.body !== undefined) {
        const version = new Dictionary<string, any>();
        version.set('type', 'JSON');
        version.set('content', options.body);
        req.Body = new Dictionary<string, any>();
        req.Body.set('Default', version);
        req.SelectedBodyVersion = 'Default';
    }
    setScript(req, { preRequestScript: options.pre ?? '', postRequestScript: options.post ?? '' });
    return req;
}

describe('VariableFlow', () => {
    it('reads the placeholders of everything that is sent', () => {
        const flow = VariableFlow.of(request({
            url: '{{baseUrl}}/accounts/{{ accountId }}',
            headers: { Authorization: 'Bearer {{token}}' },
            body: '{ "amount": {{amount}} }',
        }));
        expect(flow.uses.sort()).toEqual(['accountId', 'amount', 'baseUrl', 'token']);
        expect(flow.sets).toEqual([]);
        expect(flow.dynamic).toBe(false);
    });

    it('reads what scripts get and set, with their scope', () => {
        const flow = VariableFlow.of(request({
            pre: `const page = orpheus.environment.get('page'); orpheus.resolve("tenant")`,
            post: `orpheus.variables.set('accountId', orpheus.response.data.id)\norpheus.globals.set(\`lastRun\`, 1)\nconst again = orpheus.variables.get('accountId')`,
        }));
        expect(flow.uses.sort()).toEqual(['page', 'tenant']);
        expect(flow.sets).toEqual([{ name: 'accountId', scope: 'request' }, { name: 'lastRun', scope: 'globals' }]);
    });

    it('flags names it cannot read', () => {
        expect(VariableFlow.of(request({ post: 'const name = "id"; orpheus.environment.set(name, 1)' })).dynamic).toBe(true);
        expect(VariableFlow.of(request({ post: 'orpheus.resolve(key)' })).dynamic).toBe(true);
    });

    it('finds the requests that produce a variable', () => {
        const open = request({ post: `orpheus.variables.set('accountId', 'a')` });
        const get = request({ url: '{{baseUrl}}/accounts/{{accountId}}' });
        expect(VariableFlow.producersOf([open, get], 'accountId')).toEqual([open]);
    });
});
