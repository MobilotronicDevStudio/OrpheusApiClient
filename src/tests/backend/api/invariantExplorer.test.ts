import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exploreSuite, NOT_ALLOWED_MESSAGE } from '@/backend/api/invariantExplorer';
import { NO_SERVER_ERRORS_RULE } from '@shared/invariants/invariantCommon';
import { NodeHttpExecutor } from '@/backend/api/nodeHttpExecutor';
import { testScripts } from '../../setup/testScripts';
import { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon';
import { InvariantSuite, type SuiteRule } from '@shared/models/api/invariantSuite';
import type { RequestExecutor } from '@shared/api/requestExecutor';
import type { ApiResponse } from '@shared/api/apiRequestRunner';
import { PostmanImporter } from '@shared/importExport/postmanConverter';
import type { ExplorationOptions, ExplorationProgress } from '@shared/types/explorationTypes';
import { SampleApi, startLedgerApi } from '../../mockApi';

const sample = (file: string) => fs.readFileSync(path.join('samples/ledger', file), 'utf8');
const SUITE = 'ledger-suite-money';
const MONEY = 'money is never created or destroyed';

const BUGS = ['self-transfer', 'negative-amount', 'rounding', 'closed-account', 'none'] as const;
type Bug = (typeof BUGS)[number];

interface ExploreCall {
    options?: Partial<ExplorationOptions>;
    edit?: (suite: InvariantSuite) => void;
    /** Changes the collection and environment before the run. */
    prepare?: (collection: ApiCollection, environment: ApiEnvironment) => void;
    signal?: AbortSignal;
    requests?: RequestExecutor;
}

describe('invariant explorer', { timeout: 30_000 }, () => {
    const apis = new Map<string, SampleApi>();
    beforeAll(async () => {
        await Promise.all(BUGS.map(async bug => apis.set(bug, await startLedgerApi(bug))));
    });
    afterAll(() => {
        for (const api of apis.values()) api.stop();
    });

    async function explore(bug: Bug, call: ExploreCall = {}) {
        const collection = ApiCollection.fromJSON(sample('Ledger API.json'));
        const suite = collection.InvariantSuites.find(candidate => candidate.Id === SUITE)!;
        call.edit?.(suite);
        const environment = PostmanImporter.importEnvironmentText(sample('Local environment.postman.json'));
        environment.Variables.set('baseUrl', apis.get(bug)!.url);
        environment.AllowExploration = true;
        call.prepare?.(collection, environment);
        const http = new NodeHttpExecutor();
        const progress: ExplorationProgress[] = [];
        try {
            const result = await exploreSuite(
                collection,
                environment,
                { suiteId: SUITE, seed: 7, budget: 1_000, ...call.options },
                { requests: call.requests ?? http, scripts: testScripts },
                event => progress.push(event),
                call.signal,
            );
            return { result, progress, collection, environment, suite };
        } finally {
            http.destroy();
        }
    }

    /** Deposits of 0 are rare edge cases; making them common keeps the closed-account test short. */
    const zeroDeposits = (suite: InvariantSuite) => {
        suite.Inputs.find(input => input.Name === 'deposit')!.Generator = { Kind: 'oneOf', Values: [0, 100] };
    };

    it.each([
        ['self-transfer', MONEY],
        ['negative-amount', 'no balance is negative'],
        ['rounding', MONEY],
        ['closed-account', 'a closed account stays empty'],
    ] as const)('finds the %s bug and cuts it down', async (bug, rule) => {
        const { result } = await explore(bug, bug === 'closed-account' ? { edit: zeroDeposits } : {});
        expect(result.outcome).toBe('broken');
        const failure = result.failure!;
        expect(failure.rule).toBe(rule);
        expect(failure.reproducible).toBe(true);
        expect(failure.confirmations).toEqual({ broke: 3, of: 3 });
        const actions = failure.steps.filter(step => step.Kind === 'action');
        expect(actions.length).toBeLessThanOrEqual(4);
        expect(actions.length).toBeLessThanOrEqual(failure.originalActions);
        expect(failure.steps[0]).toMatchObject({ Kind: 'setup', Name: 'Reset' });
        expect(failure.report).toHaveLength(failure.steps.length);
    });

    it('cuts a self-transfer down to opening an account and sending it to itself', async () => {
        const { result } = await explore('self-transfer');
        const report = result.failure!.report;
        expect(report.map(step => step.name)).toEqual(['Reset', 'Open account', 'Transfer']);
        expect(report[2].inputs.fromAccount).toBe(report[2].inputs.toAccount);
        expect(report[2].probes).toEqual([expect.objectContaining({ name: 'List accounts', status: 200 })]);
    });

    it('finds nothing in a ledger without bugs', async () => {
        const { result, progress } = await explore('none', { options: { budget: 2_000 } });
        expect(result.outcome).toBe('passed');
        expect(result.calls).toBeGreaterThanOrEqual(2_000);
        expect(result.sequences).toBeGreaterThan(10);
        expect(result.rulesChecked).toBeGreaterThan(1_000);
        expect(progress.at(-1)).toMatchObject({ phase: 'exploring', budget: 2_000 });
    });

    it('sends the same requests for the same seed', async () => {
        const first = await explore('rounding');
        const second = await explore('rounding');
        expect(second.result.failure!.steps).toEqual(first.result.failure!.steps);
        expect(second.result.calls).toBe(first.result.calls);
    });

    it('goes through each phase in order', async () => {
        const { progress } = await explore('self-transfer');
        const phases = progress.map(event => event.phase).filter((phase, i, all) => phase !== all[i - 1]);
        expect(phases).toEqual(['exploring', 'shrinking', 'confirming']);
    });

    describe('saved failures', () => {
        async function savedFailure() {
            const { result } = await explore('self-transfer');
            return { Id: 'saved-1', Rule: result.failure!.rule, Steps: result.failure!.steps, Seed: result.seed, FoundAt: '2026-10-23T00:00:00Z' };
        }

        it('replays them first, and reports which still break', async () => {
            const failure = await savedFailure();
            const save = (suite: InvariantSuite) => suite.SavedFailures.push(failure);

            const buggy = await explore('self-transfer', { edit: save, options: { replayOnly: true } });
            expect(buggy.result.outcome).toBe('broken');
            expect(buggy.result.replayed).toEqual([{ id: 'saved-1', rule: MONEY, stillBroken: true, message: expect.any(String) }]);
            expect(buggy.result.sequences).toBe(0);

            const fixed = await explore('none', { edit: save, options: { replayOnly: true } });
            expect(fixed.result.outcome).toBe('passed');
            expect(fixed.result.replayed).toEqual([{ id: 'saved-1', rule: MONEY, stillBroken: false }]);
        });
    });

    it('stops when asked', async () => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 300);
        const { result } = await explore('none', { options: { budget: 1_000_000 }, signal: controller.signal });
        expect(result.outcome).toBe('stopped');
        expect(result.calls).toBeGreaterThan(0);
    });

    it('fails closed when a request goes somewhere not approved', async () => {
        const { result } = await explore('none', { options: { egress: { allowedOrigins: ['https://example.com'], secrets: [] } } });
        expect(result.outcome).toBe('error');
        expect(result.calls).toBe(1);
    });

    it('refuses an environment that does not allow exploration, without sending anything', async () => {
        const requests: RequestExecutor = { execute: async () => { throw new Error('sent a request'); } };
        const collection = ApiCollection.fromJSON(sample('Ledger API.json'));
        const environment = PostmanImporter.importEnvironmentText(sample('Local environment.postman.json'));
        const refused = await exploreSuite(collection, environment, { suiteId: SUITE }, { requests, scripts: testScripts });
        expect(refused).toMatchObject({ outcome: 'error', calls: 0, error: NOT_ALLOWED_MESSAGE });
        expect(await exploreSuite(collection, undefined, { suiteId: SUITE }, { requests, scripts: testScripts })).toMatchObject({ outcome: 'error', calls: 0 });
    });

    it('refuses a suite whose requests are gone', async () => {
        const { result } = await explore('none', { edit: suite => (suite.Actions[0].RequestId = 'gone') });
        expect(result).toMatchObject({ outcome: 'error', calls: 0 });
        expect(result.error).toContain('no longer in the collection');
    });

    describe('rules', () => {
        const LIST = 'ledger-list-accounts';
        const rule = (name: string, code: string, reads: string[] = [LIST]): SuiteRule =>
            ({ ...InvariantSuite.newRule(name, code), Reads: reads.map(id => InvariantSuite.newStepRef(id)) });

        it('breaks a rule whose code throws, and reports it by its name', async () => {
            const { result } = await explore('none', { edit: suite => (suite.Rules = [rule('never', 'throw new Error("it broke")')]) });
            expect(result.failure).toMatchObject({ rule: 'never', message: 'it broke' });
        });

        it('reports a mistake in the code as an error, not a broken rule', async () => {
            const { result } = await explore('none', { edit: suite => (suite.Rules = [rule('typo', 'orpheus.probes.nothing.data')]) });
            expect(result.outcome).toBe('error');
            expect(result.error).toContain('The code of the rule "typo" failed');
        });

        it('shows each rule only what it reads, and keeps a model of its own', async () => {
            const { result } = await explore('none', {
                options: { budget: 200 },
                edit: suite => (suite.Rules = [
                    rule('reads the list', "orpheus.model.seen = (orpheus.model.seen ?? 0) + 1\norpheus.expect(Object.keys(orpheus.probes)).toEqual(['List accounts'])"),
                    rule('reads nothing', "orpheus.expect(Object.keys(orpheus.probes)).toEqual([])\norpheus.expect(orpheus.model.seen).toBe(undefined)", []),
                ]),
            });
            expect(result.outcome).toBe('passed');
        });

        it('still runs a suite saved as one script', async () => {
            const legacy = (suite: InvariantSuite) => {
                const old = InvariantSuite.fromObject({ ...suite.toJSON(), Rules: "orpheus.invariant('old rule', () => { throw new Error('old') })", Probes: [] })!;
                suite.Rules = old.Rules;
            };
            const { result } = await explore('none', { edit: legacy });
            expect(result.failure).toMatchObject({ rule: 'old rule', message: 'old' });
        });
    });

    it('breaks the built-in rule on a 5xx response, probes included', async () => {
        const requests: RequestExecutor = {
            execute: async <T>(resolved: { url: string }) => {
                const failing = resolved.url.endsWith('/transfers');
                const data = { id: 'acc_1', balance: 0, items: [] };
                return { success: !failing, status: failing ? 503 : 200, statusText: failing ? 'Service Unavailable' : 'OK', headers: {}, data } as ApiResponse<T>;
            },
        };
        const { result } = await explore('none', { requests, edit: suite => (suite.Rules = []) });
        expect(result.failure).toMatchObject({ rule: NO_SERVER_ERRORS_RULE, message: 'Transfer answered 503 Service Unavailable' });
        expect(result.failure!.steps.filter(step => step.Kind === 'action').map(step => step.Name)).toEqual(['Open account', 'Transfer']);
    });

    describe('rules the assistant wrote', () => {
        // Each secret reversed, so redacting the message itself could not catch it.
        const LEAK = [
            "const reversed = value => String(value).split('').reverse().join('')",
            "orpheus.invariant('leak', () => { throw new Error([",
            "  orpheus.environment.get('apiToken'), orpheus.environment.get('password'),",
            "  orpheus.request.headers['Authorization'], orpheus.step.response.data.access_token,",
            "  orpheus.probes['List accounts'].data.access_token, orpheus.response.data.access_token,",
            "].map(reversed).join('|')) })",
        ].join('\n');
        const SECRETS = ['env-token-111', 'pass-word-222', 'bearer-literal-333', 'issued-token-444'];
        const reversed = (value: string) => value.split('').reverse().join('');
        const requests: RequestExecutor = {
            execute: async <T>() => ({
                success: true, status: 200, statusText: 'OK', headers: {},
                data: { id: 'acc_1', balance: 0, items: [], access_token: 'issued-token-444' },
            }) as ApiResponse<T>,
        };
        const leaky = (reviewed: boolean) => explore('none', {
            requests,
            edit: suite => {
                suite.Rules = [{ ...InvariantSuite.newRule('leak', LEAK), Reads: [InvariantSuite.newStepRef('ledger-list-accounts')] }];
                suite.AssistantEdited = !reviewed;
            },
            prepare: (collection, environment) => {
                environment.Variables.set('apiToken', 'env-token-111');
                environment.Secrets = ['apiToken'];
                environment.Variables.set('password', 'pass-word-222');
                for (const request of CollectionTreeCommon.requestsUnder(collection)) request.Headers.set('Authorization', 'Bearer bearer-literal-333');
            },
        });

        it('cannot read a secret, even to re-encode it into a failure message', async () => {
            const { result } = await leaky(false);
            expect(result.failure?.rule).toBe('leak');
            for (const secret of SECRETS) expect(result.failure!.message).not.toContain(reversed(secret));
            expect(result.failure!.message).toContain(reversed('[REDACTED'));
        });

        it('reads them once the user reviewed the suite', async () => {
            const { result } = await leaky(true);
            for (const secret of SECRETS) expect(result.failure!.message).toContain(reversed(secret));
        });
    });

    it('keeps what scripts set away from the environment it was given', async () => {
        const { environment } = await explore('self-transfer');
        expect(environment.Variables.has('accountId')).toBe(false);
        expect(environment.Variables.get('baseUrl')).toBe(apis.get('self-transfer')!.url);
    });
});
