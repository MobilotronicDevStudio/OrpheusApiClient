import { describe, expect, it } from 'vitest';
import { applyPatch, describeRequestText, validatePatch, validateVariableChange } from '@shared/assistant/requestPatch';
import { ApiRequest } from '@shared/models/api/apiRequest';
import { ApiAuthType } from '@shared/models/api/apiAuthType';
import { Dictionary } from '@shared/common/dictionary';

function request(): ApiRequest {
    const r = new ApiRequest();
    r.Name = 'Users';
    r.URL = '{{baseUrl}}/users';
    r.Headers.set('Accept', 'application/json');
    r.Headers.set('Authorization', 'Bearer real-secret-token');
    r.QueryParams.set('page', '1');
    return r;
}

describe('validatePatch', () => {
    it('accepts ordinary changes', () => {
        expect(validatePatch({
            method: 'post', url: '{{baseUrl}}/users', name: 'Create user',
            headers: { set: { 'Content-Type': 'application/json', Authorization: 'Bearer {{token}}' }, remove: ['Accept'] },
            query: { set: { api_key: '{{apiKey}}' } },
            body: { type: 'json', content: '{"name": "{{name}}"}' },
            auth: 'inherit',
        })).toBeNull();
    });

    it('rejects a literal credential in a sensitive header, query parameter or form field', () => {
        expect(validatePatch({ headers: { set: { Authorization: 'Bearer abc123' } } })).toMatch(/placeholder/);
        expect(validatePatch({ headers: { set: { 'X-Api-Key': 'abc123' } } })).toMatch(/placeholder/);
        expect(validatePatch({ headers: { set: { 'X-Key': 'abc123' } } })).toMatch(/placeholder/);
        expect(validatePatch({ query: { set: { 'subscription-key': 'abc' } } })).toMatch(/placeholder/);
        // Ordinary names that merely contain "key" are fine.
        expect(validatePatch({ query: { set: { keyword: 'dogs', monkey: 'yes' } } })).toBeNull();
        expect(validatePatch({ query: { set: { access_token: 'abc' } } })).toMatch(/placeholder/);
        expect(validatePatch({ body: { type: 'form-urlencoded', fields: { password: 'hunter2' } } })).toMatch(/placeholder/);
        // A placeholder mixed with literal text could smuggle data too.
        expect(validatePatch({ headers: { set: { Authorization: 'Bearer {{token}}-extra' } } })).toMatch(/placeholder/);
    });

    it('rejects redaction markers anywhere', () => {
        for (const patch of [
            { url: 'https://x.test/?k=[REDACTED]' },
            { headers: { set: { 'X-Note': '[REDACTED:apiToken]' } } },
            { body: { type: 'json' as const, content: '{"t":"[REDACTED]"}' } },
            { testScript: "orpheus.log('[REDACTED]')" },
        ]) {
            expect(validatePatch(patch)).toMatch(/redaction marker/);
        }
    });

    it('rejects URLs that are not http(s) or a placeholder', () => {
        expect(validatePatch({ url: 'file:///etc/passwd' })).toMatch(/http/);
        expect(validatePatch({ url: 'javascript:alert(1)' })).toMatch(/http/);
        expect(validatePatch({ url: 'https://api.example.com/{{id}}' })).toBeNull();
        expect(validatePatch({ url: '{{baseUrl}}/x' })).toBeNull();
    });

    it('rejects unknown methods, empty names and body types', () => {
        expect(validatePatch({ method: 'BREW' })).toMatch(/Unknown method/);
        expect(validatePatch({ name: '  ' })).toMatch(/empty/);
        expect(validatePatch({ body: { type: 'yaml' as never } })).toMatch(/body type/);
    });
});

describe('applyPatch', () => {
    it('changes only what the patch names, keeping masked values intact', () => {
        const r = request();
        applyPatch(r, { method: 'post', headers: { set: { 'X-Trace': '1' }, remove: ['accept'] } });
        expect(r.Verb).toBe('POST');
        expect(r.URL).toBe('{{baseUrl}}/users');
        expect(r.Headers.items).toEqual({ Authorization: 'Bearer real-secret-token', 'X-Trace': '1' });
        expect(r.QueryParams.items).toEqual({ page: '1' });
    });

    it('replaces a header regardless of its case', () => {
        const r = request();
        applyPatch(r, { headers: { set: { authorization: 'Bearer {{token}}' } } });
        expect(r.Headers.items).toEqual({ Accept: 'application/json', authorization: 'Bearer {{token}}' });
    });

    it('writes a first body and selects it', () => {
        const r = request();
        applyPatch(r, { body: { type: 'json', content: '{"a":1}' } });
        expect(r.SelectedBodyVersion).toBe('Default');
        expect(r.Body?.get('Default').get('type')).toBe('JSON');
        expect(r.Body?.get('Default').get('content')).toBe('{"a":1}');
    });

    it('writes a new body version without selecting it', () => {
        const r = request();
        applyPatch(r, { body: { type: 'json', content: '{}' } });
        applyPatch(r, { body: { type: 'form-urlencoded', fields: { a: '1' } }, bodyVersion: 'form' });
        expect(r.SelectedBodyVersion).toBe('Default');
        expect(r.Body?.get('form').get('content').items).toEqual({ a: '1' });
    });

    it('converts an old flat body to versions before writing', () => {
        const r = request();
        r.Body = new Dictionary<string, any>();
        r.Body.set('type', 'Raw');
        r.Body.set('content', 'old');
        applyPatch(r, { body: { type: 'text', content: 'new' }, bodyVersion: 'v2' });
        expect(r.Body.keys().sort()).toEqual(['Default', 'v2']);
        expect(r.Body.get('Default').get('content')).toBe('old');
    });

    it('sets auth only to inherit or none', () => {
        const r = request();
        applyPatch(r, { auth: 'none' });
        expect((r.Auth as { type: string }).type).toBe(ApiAuthType.NONE);
        applyPatch(r, { auth: 'inherit' });
        expect((r.Auth as { type: string }).type).toBe(ApiAuthType.INHERIT);
    });

    it('writes scripts into the selected version, or creates a named one unselected', () => {
        const r = request();
        applyPatch(r, { testScript: 'a' });
        applyPatch(r, { testScript: 'b', scriptVersion: 'contract' });
        expect(r.RequestScript.postRequestScript).toBe('a');
        expect(r.Script?.keys()).toEqual(['Default', 'contract']);
    });
});

describe('validateVariableChange', () => {
    it('accepts ordinary variables', () => {
        expect(validateVariableChange({ set: { baseUrl: 'https://x.test', pageSize: '50' }, remove: ['old'] }, [])).toBeNull();
    });

    it('refuses secret variables, credential-like names, braces and markers', () => {
        expect(validateVariableChange({ set: { tenant: 'x' } }, ['tenant'])).toMatch(/secret/);
        expect(validateVariableChange({ remove: ['tenant'] }, ['tenant'])).toMatch(/secret/);
        expect(validateVariableChange({ set: { password: 'x' } }, [])).toMatch(/credential/);
        expect(validateVariableChange({ set: { 'api-key': 'x' } }, [])).toMatch(/credential/);
        expect(validateVariableChange({ set: { '{{baseUrl}}': 'x' } }, [])).toMatch(/without braces/);
        expect(validateVariableChange({ set: { note: '[REDACTED]' } }, [])).toMatch(/redaction/);
        expect(validateVariableChange({}, [])).toMatch(/Pass variables/);
    });
});

describe('describeRequestText', () => {
    it('lists the definition line by line, for diffs', () => {
        const r = request();
        applyPatch(r, { body: { type: 'json', content: '{\n  "a": 1\n}' } });
        expect(describeRequestText(r)).toBe([
            'GET {{baseUrl}}/users',
            'Header Accept: application/json',
            'Header Authorization: Bearer real-secret-token',
            'Query page=1',
            'Auth: inherit',
            'Body Default (selected): JSON',
            '  {',
            '    "a": 1',
            '  }',
        ].join('\n'));
    });
});
