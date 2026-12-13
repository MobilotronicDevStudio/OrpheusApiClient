import { describe, expect, it } from 'vitest';
import { ApiCollection } from '@shared/models/api/apiCollection';
import { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import { InvariantSuite } from '@shared/models/api/invariantSuite';

function moneySuite(): InvariantSuite {
    const suite = new InvariantSuite('Money', 'suite-1');
    suite.Description = 'Money stays put';
    suite.Setup = [{ ...InvariantSuite.newStepRef('req-reset', 'Reset'), Id: 'setup-1' }];
    suite.Actions = [{ ...InvariantSuite.newAction('req-transfer', 'Transfer'), Id: 'action-1', Weight: 3 }];
    suite.Pools = [{ Name: 'accounts', Variables: ['accountId'] }];
    suite.Inputs = [
        { Name: 'amount', Generator: { Kind: 'decimal', Min: 0.01, Max: 200, Places: 2 } },
        { Name: 'from', Generator: { Kind: 'fromPool', Pool: 'accounts' } },
    ];
    suite.Rules = [{ Id: 'rule-1', Name: 'total', Reads: [{ ...InvariantSuite.newStepRef('req-list', 'List'), Id: 'probe-1' }], Code: 'orpheus.expect(1).toBe(1)' }];
    suite.NoServerErrors = false;
    suite.AssistantEdited = true;
    suite.Settings = { Preset: 'ci', Budget: 2_000, StepsPerSequence: 30, Seed: 9, EnvironmentId: 'env-1', InRangeOnly: true };
    suite.SavedFailures = [{
        Id: 'failure-1',
        Rule: 'total',
        Seed: 9,
        FoundAt: '2026-10-23T10:00:00Z',
        Steps: [
            { Id: 0, Kind: 'setup', RequestId: 'req-reset', Name: 'Reset', Inputs: {} },
            { Id: 1, Kind: 'action', RequestId: 'req-transfer', Name: 'Transfer', Inputs: { amount: { Value: 5 }, from: { Pool: 'accounts', FromStep: 0, Variable: 'accountId' } } },
        ],
    }];
    return suite;
}

describe('InvariantSuite', () => {
    it('keeps every field through save and load', () => {
        const suite = moneySuite();
        const loaded = InvariantSuite.fromObject(JSON.parse(JSON.stringify(suite.toJSON())))!;
        expect(loaded.toJSON()).toEqual(suite.toJSON());
    });

    it('reads a damaged suite as far as it can', () => {
        const loaded = InvariantSuite.fromObject({
            Name: 'Odd',
            Actions: [{ RequestId: 'req-1', Weight: 1e9 }, { Weight: 1 }, 'nonsense'],
            Inputs: [
                { Name: 'n', Generator: { Kind: 'integer', Min: 10, Max: 1 } },
                { Name: 'n', Generator: { Kind: 'boolean' } },
                { Name: 'x', Generator: { Kind: 'teleport' } },
                { Name: 'empty', Generator: { Kind: 'oneOf', Values: [] } },
            ],
            Settings: { Preset: 'warp', Budget: -5, StepsPerSequence: 'many', Seed: -1, InRangeOnly: 'yes' },
            SavedFailures: [{ Rule: 'r', Steps: [{ Id: 'one', RequestId: 'a' }, { Id: 1, RequestId: 'a', Inputs: { v: { Value: null }, bad: 3 } }] }],
        })!;
        expect(loaded.Actions).toEqual([expect.objectContaining({ RequestId: 'req-1', Weight: 100 })]);
        expect(loaded.Inputs).toEqual([{ Name: 'n', Generator: { Kind: 'integer', Min: 10, Max: 10 } }]);
        expect(loaded.Settings).toEqual({ Preset: 'quick', Budget: 1, StepsPerSequence: 20 });
        expect(loaded.SavedFailures[0].Steps).toEqual([{ Id: 1, Kind: 'action', RequestId: 'a', Name: '', Inputs: { v: { Value: null } } }]);
        expect(loaded.NoServerErrors).toBe(true);
        expect(InvariantSuite.fromObject(null)).toBeNull();
        expect(InvariantSuite.fromObject([])).toBeNull();
    });

    it('copies with new ids for the suite, its steps and failures', () => {
        const suite = moneySuite();
        const copy = InvariantSuite.copyOf(suite, 'Money 2');
        expect(copy.Name).toBe('Money 2');
        expect(copy.Id).not.toBe(suite.Id);
        expect(copy.Actions[0].Id).not.toBe(suite.Actions[0].Id);
        expect(copy.SavedFailures[0].Id).not.toBe(suite.SavedFailures[0].Id);
        expect(copy.Rules[0]).toMatchObject({ Name: 'total', Code: suite.Rules[0].Code });
        expect(copy.Rules[0].Id).not.toBe(suite.Rules[0].Id);
        expect(copy.Rules[0].Reads[0].Id).not.toBe(suite.Rules[0].Reads[0].Id);
    });

    it('turns a suite saved as one rules script into one rule that reads its old probes', () => {
        const old = { Name: 'Old', Probes: [{ Id: 'probe-1', RequestId: 'req-list' }], Rules: "orpheus.invariant('total', () => {})" };
        const loaded = InvariantSuite.fromObject(old)!;
        expect(loaded.Rules).toEqual([{ Id: expect.any(String), Name: 'total', Reads: [{ Id: 'probe-1', RequestId: 'req-list' }], Code: old.Rules }]);
        expect(loaded.Probes.map(ref => ref.RequestId)).toEqual(['req-list']);
        expect(loaded.toJSON()).not.toHaveProperty('Probes');
    });

    it('sends each request the rules read once, in the order they first read it', () => {
        const suite = moneySuite();
        suite.Rules.push({ ...InvariantSuite.newRule('again'), Reads: [InvariantSuite.newStepRef('req-list'), InvariantSuite.newStepRef('req-other')] });
        expect(suite.Probes.map(ref => ref.RequestId)).toEqual(['req-list', 'req-other']);
    });

    it('is saved with its collection, only when there is one', () => {
        const collection = new ApiCollection('Bank', '');
        expect(collection.toJSON()).not.toHaveProperty('InvariantSuites');
        collection.InvariantSuites.push(moneySuite());
        const loaded = ApiCollection.fromJSON(collection.toJSONString());
        expect(loaded.InvariantSuites.map(suite => suite.toJSON())).toEqual([moneySuite().toJSON()]);
    });

    it('gets a new id when a hand-copied suite repeats one', () => {
        const collection = new ApiCollection('Bank', '');
        collection.InvariantSuites.push(moneySuite(), moneySuite());
        const loaded = ApiCollection.fromJSON(collection.toJSONString());
        expect(loaded.InvariantSuites[0].Id).toBe('suite-1');
        expect(loaded.InvariantSuites[1].Id).not.toBe('suite-1');
    });
});

describe('ApiEnvironment.AllowExploration', () => {
    it('is off unless saved on, and only saved when on', () => {
        const environment = new ApiEnvironment('env-1', 'Local');
        expect(environment.AllowExploration).toBe(false);
        expect(environment.toJSON()).not.toHaveProperty('AllowExploration');
        environment.AllowExploration = true;
        expect(ApiEnvironment.fromObject(environment.toJSON()).AllowExploration).toBe(true);
        expect(environment.clone().AllowExploration).toBe(true);
        expect(ApiEnvironment.fromObject({ Id: 'e', AllowExploration: 'yes' }).AllowExploration).toBe(false);
    });
});
