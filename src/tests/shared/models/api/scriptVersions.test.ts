import { describe, expect, it } from 'vitest';
import { ApiRequest } from '@shared/models/api/apiRequest';
import { Dictionary } from '@shared/common/dictionary';
import type { ApiRequestScript } from '@shared/models/api/apiRequestScript';

function withScripts(...scripts: Required<ApiRequestScript>[]): ApiRequest {
    const request = new ApiRequest();
    request.Script = new Dictionary<string, ApiRequestScript>();
    scripts.forEach(s => request.Script!.set(s.name, s));
    request.SelectedScriptVersion = scripts[0]?.name ?? '';
    return request;
}

describe('script versions', () => {
    it('start with no scripts', () => {
        const request = new ApiRequest();
        expect(request.Script).toBeUndefined();
        expect(request.RequestScript).toEqual({ name: '', preRequestScript: '', postRequestScript: '' });
    });

    it('read the selected version through RequestScript', () => {
        const request = withScripts(
            { name: 'smoke', preRequestScript: 'p1', postRequestScript: 't1' },
            { name: 'contract', preRequestScript: 'p2', postRequestScript: 't2' },
        );
        request.SelectedScriptVersion = 'contract';
        expect(request.RequestScript.postRequestScript).toBe('t2');
    });

    it('return an empty script when the selection is unknown', () => {
        const request = withScripts({ name: 'smoke', preRequestScript: 'p', postRequestScript: 't' });
        request.SelectedScriptVersion = 'gone';
        expect(request.RequestScript.postRequestScript).toBe('');
    });

    it('round-trip several versions and the selection', () => {
        const request = withScripts(
            { name: 'smoke', preRequestScript: '', postRequestScript: 'smoke' },
            { name: 'contract', preRequestScript: 'setup', postRequestScript: 'schema' },
        );
        request.SelectedScriptVersion = 'contract';

        const loaded = ApiRequest.fromJSON(request.toJSONString());
        expect(loaded.Script?.values()).toEqual(request.Script?.values());
        expect(loaded.SelectedScriptVersion).toBe('contract');
        expect(loaded.RequestScript.postRequestScript).toBe('schema');
    });

    it('ignore malformed versions in a file', () => {
        const loaded = ApiRequest.fromObject({ Script: [null, { name: '' }, 3, { name: 'ok', postRequestScript: 't' }] });
        expect(loaded.Script?.keys()).toEqual(['ok']);
        expect(loaded.SelectedScriptVersion).toBe('ok');
    });
});
