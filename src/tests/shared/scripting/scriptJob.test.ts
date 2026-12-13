import { describe, expect, it } from 'vitest';
import { isProxy, reactive } from 'vue';
import { runScriptJob } from '@shared/scripting/scriptRunner';
import { applyScriptWrites } from '@shared/scripting/requestScripts';
import { VariableScopes } from '@shared/api/variableScopes';
import { Dictionary } from '@shared/common/dictionary';
import type { ScriptJob } from '@shared/scripting/scriptContext';

const job = (script: string, variables: ScriptJob['variables'] = {}): ScriptJob => ({
    script,
    request: { url: 'https://api.test/items', method: 'GET', headers: { Accept: 'application/json' } },
    variables,
});

describe('script job', () => {
    it('returns the writes in the order the script made them', async () => {
        const run = await runScriptJob(job(`
            orpheus.environment.set('token', 'abc', { secret: true });
            orpheus.globals.set('count', 2);
            orpheus.environment.unset('old');`,
            { environment: { old: 'x' }, globals: {} },
        ));
        expect(run.result.success).toBe(true);
        expect(run.writes).toEqual([
            { kind: 'set', scope: 'environment', name: 'token', value: 'abc' },
            { kind: 'markSecret', scope: 'environment', name: 'token' },
            { kind: 'set', scope: 'globals', name: 'count', value: 2 },
            { kind: 'unset', scope: 'environment', name: 'old' },
        ]);
    });

    it('lets a script read its own writes', async () => {
        const run = await runScriptJob(job(`
            orpheus.environment.set('page', 2);
            orpheus.log(String(orpheus.environment.get('page')), String(orpheus.resolve('page')));`,
            { environment: { page: 1 } },
        ));
        expect(run.result.logs).toEqual(['2 2']);
    });

    it('leaves out writes to a scope the run does not have', async () => {
        const run = await runScriptJob(job(`orpheus.collectionVariables.set('id', 1);`, { environment: {} }));
        expect(run.writes).toEqual([]);
        expect(run.result.logs[0]).toMatch(/was ignored/);
    });

    it('does not change the job it was given', async () => {
        const given = job(`orpheus.request.headers.A = '1'; orpheus.environment.set('a', 1);`, { environment: {} });
        const copy = structuredClone(given);
        const run = await runScriptJob(given);
        expect(given).toEqual(copy);
        expect(run.request.headers).toEqual({ Accept: 'application/json', A: '1' });
    });

    it('returns only data that can be sent to another thread', async () => {
        const run = await runScriptJob(job(`orpheus.test('ok', () => {}); orpheus.globals.set('n', { a: [1] }); null.x;`, { globals: {} }));
        expect(run.result.success).toBe(false);
        expect(structuredClone(run)).toEqual(run);
    });

    it('copies variables held in reactive state', async () => {
        const environment = reactive(new Dictionary<string, unknown>());
        environment.items = { page: 1, filter: { tags: ['a'] } };
        const scopes = new VariableScopes({ environment });
        const snapshot = scopes.snapshot();
        expect(snapshot).toEqual({ environment: { page: 1, filter: { tags: ['a'] } } });
        expect(isProxy(snapshot.environment)).toBe(false);
        expect(structuredClone(snapshot)).toEqual(snapshot);

        const run = await runScriptJob(job(`orpheus.environment.set('page', orpheus.environment.get('page') + 1);`, snapshot));
        applyScriptWrites(scopes, run.writes);
        expect(environment.items.page).toBe(2);
    });

    it('applies the writes to the real scopes', async () => {
        const environment = new Dictionary<string, unknown>();
        environment.items = { old: 'x' };
        const scopes = new VariableScopes({ environment });
        const run = await runScriptJob(job(
            `orpheus.environment.set('token', 'abc', { secret: true }); orpheus.environment.unset('old');`,
            scopes.snapshot(),
        ));
        expect(environment.items).toEqual({ old: 'x' });

        applyScriptWrites(scopes, run.writes);
        expect(environment.items).toEqual({ token: 'abc' });
        expect(scopes.dirtyScopes()).toEqual(['environment']);
        expect(scopes.secretsMarked()).toEqual({ environment: ['token'] });
        expect(scopes.writeCount).toBe(2);
    });
    describe('with an exploration', () => {
        const exploration = {
            step: { index: 2, action: 'Transfer', inputs: { amount: 5 }, response: { status: 201, data: { id: 't1' } } },
            probes: { 'List accounts': { status: 200, data: { items: [{ balance: 10 }] } } },
            model: { deposited: 10 },
        };

        it('gives rules the step, the probes and the model, and returns the model', async () => {
            const run = await runScriptJob({ ...job(`
                orpheus.model.seen = (orpheus.model.seen ?? 0) + orpheus.step.inputs.amount;
                orpheus.invariant('total', () => {
                    const total = orpheus.probes['List accounts'].data.items[0].balance;
                    orpheus.expect(total).toBe(orpheus.model.deposited);
                });
                orpheus.invariant('step', () => orpheus.expect(orpheus.step.action).toBe('Deposit'));`), exploration });
            expect(run.result.tests).toEqual([
                { name: 'total', passed: true },
                { name: 'step', passed: false, error: 'Expected: "Transfer" to be "Deposit"' },
            ]);
            expect(run.model).toEqual({ deposited: 10, seen: 5 });
        });

        it('keeps the step and probes read-only', async () => {
            const run = await runScriptJob({ ...job(`orpheus.step.index = 9;`), exploration });
            expect(run.result.success).toBe(false);
        });

        it('leaves them out of ordinary scripts', async () => {
            const run = await runScriptJob(job(`orpheus.log(String(orpheus.step), String(orpheus.model), typeof orpheus.invariant);`));
            expect(run.result.logs).toEqual(['undefined undefined undefined']);
            expect(run).not.toHaveProperty('model');
        });
    });
});
