import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runCollection } from '@/backend/api/collectionRunner';
import { NodeHttpExecutor } from '@/backend/api/nodeHttpExecutor';
import { testScripts } from '../../setup/testScripts';
import { ApiCollection } from '@shared/models/api/apiCollection';
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon';
import { PostmanImporter } from '@shared/importExport/postmanConverter';
import { SampleApi, startLedgerApi } from '../../mockApi';

const sample = (file: string) => fs.readFileSync(path.join('samples/ledger', file), 'utf8');

class Ledger {
    constructor(private readonly api: SampleApi) {}

    public async call(method: string, route: string, body?: unknown): Promise<{ status: number; data: any }> {
        const response = await fetch(this.api.url + route, {
            method,
            headers: { 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, data: await response.json() };
    }

    public async open(owner: string, deposit = 0): Promise<string> {
        return (await this.call('POST', '/accounts', { owner, deposit })).data.id;
    }

    public async balance(id: string): Promise<number> {
        return (await this.call('GET', `/accounts/${id}`)).data.balance;
    }

    public transfer(from: string, to: string, amount: number) {
        return this.call('POST', '/transfers', { from, to, amount });
    }
}

describe('ledger sample API', () => {
    let buggyApi: SampleApi;
    let cleanApi: SampleApi;
    let buggy: Ledger;
    let clean: Ledger;
    beforeAll(async () => {
        [buggyApi, cleanApi] = await Promise.all([startLedgerApi('all'), startLedgerApi('none')]);
        buggy = new Ledger(buggyApi);
        clean = new Ledger(cleanApi);
    });
    afterAll(() => {
        buggyApi.stop();
        cleanApi.stop();
    });
    beforeEach(async () => {
        await Promise.all([buggy.call('POST', '/reset'), clean.call('POST', '/reset')]);
    });

    it('lists the bugs it was started with', async () => {
        expect((await buggy.call('GET', '/health')).data.bugs).toHaveLength(5);
        expect((await clean.call('GET', '/health')).data.bugs).toEqual([]);
    });

    it('moves money between accounts', async () => {
        for (const ledger of [buggy, clean]) {
            const a = await ledger.open('A', 100);
            const b = await ledger.open('B', 100);
            expect((await ledger.transfer(a, b, 40)).status).toBe(201);
            expect([await ledger.balance(a), await ledger.balance(b)]).toEqual([60, 140]);
            expect((await ledger.transfer(a, b, 61)).status).toBe(409);
        }
    });

    it('self-transfer: doubles the money with the bug, refuses it without', async () => {
        const a = await buggy.open('A', 100);
        await buggy.transfer(a, a, 100);
        expect(await buggy.balance(a)).toBe(200);

        const c = await clean.open('A', 100);
        expect((await clean.transfer(c, c, 100)).data.error).toBe('same_account');
    });

    it('negative-amount: pulls money from the receiver with the bug', async () => {
        const a = await buggy.open('A', 100);
        const b = await buggy.open('B', 10);
        await buggy.transfer(a, b, -50);
        expect(await buggy.balance(b)).toBe(-40);

        const c = await clean.open('A', 100);
        const d = await clean.open('B', 10);
        expect((await clean.transfer(c, d, -50)).status).toBe(422);
    });

    it('rounding: debits only whole units with the bug', async () => {
        const a = await buggy.open('A', 100);
        const b = await buggy.open('B');
        await buggy.transfer(a, b, 10.75);
        expect([await buggy.balance(a), await buggy.balance(b)]).toEqual([90, 10.75]);

        const c = await clean.open('A', 100);
        const d = await clean.open('B');
        await clean.transfer(c, d, 10.75);
        expect([await clean.balance(c), await clean.balance(d)]).toEqual([89.25, 10.75]);
    });

    it('closed-account: lets a closed account receive with the bug', async () => {
        for (const [ledger, status] of [[buggy, 201], [clean, 409]] as const) {
            const a = await ledger.open('A', 100);
            const closed = await ledger.open('C');
            await ledger.call('POST', `/accounts/${closed}/close`);
            expect((await ledger.transfer(a, closed, 5)).status).toBe(status);
        }
    });

    it('overdraft-race: two transfers at once can overdraw with the bug', async () => {
        const a = await buggy.open('A', 100);
        const b = await buggy.open('B');
        await Promise.all([buggy.transfer(a, b, 80), buggy.transfer(a, b, 80)]);
        expect(await buggy.balance(a)).toBe(-60);

        const c = await clean.open('A', 100);
        const d = await clean.open('B');
        await Promise.all([clean.transfer(c, d, 80), clean.transfer(c, d, 80)]);
        expect(await clean.balance(c)).toBe(20);
    });

    it('runs the happy path plan, which passes even with the bugs on', async () => {
        const collection = ApiCollection.fromJSON(sample('Ledger API.json'));
        const plan = collection.ExecutionPlans[0];
        expect(ExecutionPlanCommon.brokenSteps(collection, plan)).toBe(0);

        const environment = PostmanImporter.importEnvironmentText(sample('Local environment.postman.json'));
        environment.Variables.set('baseUrl', buggyApi.url);
        const requests = new NodeHttpExecutor();
        try {
            const run = await runCollection(
                collection,
                environment,
                { ...ExecutionPlanCommon.runOptions(plan), plan: ExecutionPlanCommon.selection(plan) },
                { requests, scripts: testScripts },
            );
            expect(run.results.map(r => [r.requestName, r.response.status])).toEqual([
                ['Reset', 200],
                ['Open account', 201],
                ['Open account', 201],
                ['Transfer', 201],
                ['List accounts', 200],
            ]);
            expect(run.failed).toBe(0);
            expect(run.results[4].response.data).toMatchObject({ items: [{ balance: 60 }, { balance: 140 }] });
        } finally {
            requests.destroy();
        }
    });
});
