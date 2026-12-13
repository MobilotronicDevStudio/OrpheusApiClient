import { describe, expect, it } from 'vitest';
import { VariableScopes } from '@shared/api/variableScopes';
import { Dictionary } from '@shared/common/dictionary';

function dictionary(items: Record<string, unknown>): Dictionary<string, any> {
    const d = new Dictionary<string, any>();
    d.items = { ...items };
    return d;
}

describe('VariableScopes', () => {
    describe('names saved with braces by older builds', () => {
        it('are found by get, getIn and resolve alike', () => {
            const scopes = new VariableScopes({ environment: dictionary({ '{{breed_id}}': 'akita' }) });
            expect(scopes.get('breed_id')).toBe('akita');
            expect(scopes.getIn('environment', 'breed_id')).toBe('akita');
            expect(scopes.resolve('/breeds/{{breed_id}}')).toBe('/breeds/akita');
        });

        it('are replaced by set, not shadowed', () => {
            const env = dictionary({ '{{breed_id}}': 'akita' });
            const scopes = new VariableScopes({ environment: env });
            scopes.set('environment', 'breed_id', 'beagle');
            expect(env.items).toEqual({ breed_id: 'beagle' });
        });

        it('are removed by unset', () => {
            const env = dictionary({ '{{breed_id}}': 'akita' });
            const scopes = new VariableScopes({ environment: env });
            expect(scopes.unset('environment', 'breed_id')).toBe(true);
            expect(env.items).toEqual({});
        });
    });

    it('reports a write to a missing scope as not landed', () => {
        const scopes = new VariableScopes({ globals: dictionary({}) });
        expect(scopes.hasScope('environment')).toBe(false);
        expect(scopes.set('environment', 'x', 1)).toBe(false);
        expect(scopes.dirtyScopes()).toEqual([]);
    });

    it('counts writes', () => {
        const scopes = new VariableScopes({ environment: dictionary({ a: 1 }) });
        const before = scopes.writeCount;
        scopes.getIn('environment', 'a');
        expect(scopes.writeCount).toBe(before);
        scopes.set('environment', 'b', 2);
        scopes.unset('environment', 'a');
        expect(scopes.writeCount).toBe(before + 2);
    });

    it('collects variables marked secret, per scope', () => {
        const scopes = new VariableScopes({ environment: dictionary({}), globals: dictionary({}) });
        scopes.markSecret('environment', 'token');
        scopes.markSecret('environment', 'token');
        scopes.markSecret('globals', 'sid');
        expect(scopes.secretsMarked()).toEqual({ environment: ['token'], globals: ['sid'] });
        expect(scopes.dirtyScopes().sort()).toEqual(['environment', 'globals']);
    });
});
