import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, inject, it } from 'vitest';
import { ScriptHost, isScriptJob, type ScriptHostOptions } from '@/backend/scripting/scriptHost';
import { SCRIPT_STOPPED_MESSAGE } from '@shared/scripting/scriptRunner';
import type { ScriptJob } from '@shared/scripting/scriptContext';

const job = (script: string, variables: ScriptJob['variables'] = {}): ScriptJob => ({
    script,
    request: { url: 'https://api.test/items', method: 'GET', headers: {} },
    variables,
});

/** Keeps the worker busy without letting the engine's own deadline stop it. */
const busy = (ms: number) => job(`const until = Date.now() + ${ms}; while (Date.now() < until) {}`);

describe('script host', () => {
    const hosts: ScriptHost[] = [];
    afterEach(async () => {
        for (const host of hosts.splice(0)) await host.dispose();
    });

    function setup(options?: ScriptHostOptions) {
        const workers: Worker[] = [];
        const host = new ScriptHost(() => {
            const worker = new Worker(inject('scriptWorkerPath'), { execArgv: [] });
            workers.push(worker);
            return worker;
        }, options);
        hosts.push(host);
        return { host, workers };
    }

    it('runs a script on a worker and returns its changes', async () => {
        const { host, workers } = setup();
        const run = await host.run(job(`orpheus.environment.set('token', 'abc'); orpheus.request.headers.A = '1';`, { environment: {} }));
        expect(run.result.success).toBe(true);
        expect(run.request.headers).toEqual({ A: '1' });
        expect(run.writes).toEqual([{ kind: 'set', scope: 'environment', name: 'token', value: 'abc' }]);
        expect(workers).toHaveLength(1);
    });

    it('keeps the calling thread free while a script runs', async () => {
        const { host } = setup();
        let ticks = 0;
        const timer = setInterval(() => ticks++, 50);
        const run = await host.run(busy(1500));
        clearInterval(timer);
        expect(run.result.success).toBe(true);
        expect(ticks).toBeGreaterThanOrEqual(10);
    }, 20_000);

    it('terminates a script that misses the hard deadline, and runs the next on a fresh worker', async () => {
        const { host, workers } = setup({ hardDeadlineMs: 500 });
        const started = Date.now();
        const stopped = await host.run(job('while (true) {}'));
        // Well before the engine's own 10 second deadline, so the host stopped it.
        expect(Date.now() - started).toBeLessThan(5000);
        expect(stopped.result).toEqual({ success: false, error: SCRIPT_STOPPED_MESSAGE, logs: [], tests: [] });
        expect(stopped.writes).toEqual([]);

        const next = await host.run(job(`orpheus.log('fine')`));
        expect(next.result.logs).toEqual(['fine']);
        expect(workers).toHaveLength(2);
    }, 20_000);

    it('fails the script when its worker dies, and recovers', async () => {
        const { host, workers } = setup();
        const pending = host.run(busy(5000));
        await new Promise(resolve => setTimeout(resolve, 300));
        await workers[0].terminate();
        const run = await pending;
        expect(run.result.success).toBe(false);
        expect(run.result.error).toBe('The script engine stopped unexpectedly.');

        expect((await host.run(job(`orpheus.log('fine')`))).result.logs).toEqual(['fine']);
    }, 20_000);

    it('runs at most the worker limit at once and queues the rest', async () => {
        const { host, workers } = setup({ maxWorkers: 2 });
        const runs = await Promise.all([busy(300), busy(300), busy(300), busy(300)].map(j => host.run(j)));
        expect(runs.every(run => run.result.success)).toBe(true);
        expect(workers).toHaveLength(2);
    }, 20_000);

    it('reuses an idle worker', async () => {
        const { host, workers } = setup();
        await host.run(job('1'));
        await host.run(job('2'));
        expect(workers).toHaveLength(1);
    });

    it('checks syntax on a worker', async () => {
        const { host } = setup();
        expect(await host.checkSyntax(`orpheus.log('ok')`)).toBeNull();
        expect(await host.checkSyntax('let = ;')).toMatch(/line 1/);
    });

    it('fails waiting and running scripts when disposed', async () => {
        const { host } = setup({ maxWorkers: 1 });
        const running = host.run(busy(5000));
        const waiting = host.run(job('1'));
        await new Promise(resolve => setTimeout(resolve, 200));
        await host.dispose();
        for (const run of await Promise.all([running, waiting])) {
            expect(run.result.error).toBe('The script engine was shut down.');
        }
    }, 20_000);
});

describe('script job check', () => {
    const valid = (): ScriptJob => ({
        script: 'orpheus.log(1)',
        request: { url: 'https://api.test', method: 'POST', headers: { A: '1' }, body: '{}' },
        response: { status: 200, statusText: 'OK', data: { a: 1 }, headers: {} },
        variables: { environment: { token: 'x' }, globals: {} },
    });

    it('accepts a job', () => {
        expect(isScriptJob(valid())).toBe(true);
        expect(isScriptJob({ ...valid(), response: undefined, variables: {} })).toBe(true);
    });

    it.each([
        ['no script', (j: any) => { delete j.script; }],
        ['a request without a url', (j: any) => { delete j.request.url; }],
        ['a header that is not text', (j: any) => { j.request.headers.A = 1; }],
        ['a body that is not text', (j: any) => { j.request.body = { a: 1 }; }],
        ['a response without a status', (j: any) => { j.response = {}; }],
        ['an unknown scope', (j: any) => { j.variables.secrets = {}; }],
        ['a scope that is not an object', (j: any) => { j.variables.environment = 'x'; }],
    ])('rejects %s', (_label, change) => {
        const job = valid();
        change(job);
        expect(isScriptJob(job)).toBe(false);
    });

    it('rejects values that are not jobs', () => {
        for (const value of [null, undefined, 'job', [], 42]) expect(isScriptJob(value)).toBe(false);
    });
});
