import { describe, expect, it } from 'vitest';
import { ApiCollection } from '@shared/models/api/apiCollection';
import { ApiRequest } from '@shared/models/api/apiRequest';
import { InvariantSuite } from '@shared/models/api/invariantSuite';
import { DEFAULT_CI_SEED, InvariantCommon } from '@shared/invariants/invariantCommon';

function collectionWith(...suites: InvariantSuite[]): ApiCollection {
    const collection = new ApiCollection('Bank', '');
    for (const id of ['req-open', 'req-transfer']) {
        const request = new ApiRequest();
        request.Id = id;
        request.Name = id;
        collection.Requests.push(request);
    }
    collection.InvariantSuites.push(...suites);
    return collection;
}

function suite(name = 'Money', id = 'suite-1'): InvariantSuite {
    const result = new InvariantSuite(name, id);
    result.Actions = [InvariantSuite.newAction('req-open'), InvariantSuite.newAction('req-transfer')];
    return result;
}

describe('InvariantCommon', () => {
    it('takes the budget from the preset, and the seed from the suite or the ci default', () => {
        const ci = suite();
        ci.Settings.Preset = 'ci';
        expect(InvariantCommon.settingsFor(ci)).toEqual({ budget: 2_000, seed: DEFAULT_CI_SEED, stepsPerSequence: 20, inRangeOnly: false });
        ci.Settings.Seed = 42;
        expect(InvariantCommon.settingsFor(ci).seed).toBe(42);

        const custom = suite();
        custom.Settings = { Preset: 'custom', Budget: 123, StepsPerSequence: 5 };
        expect(InvariantCommon.settingsFor(custom, { seed: 7 })).toEqual({ budget: 123, seed: 7, stepsPerSequence: 5, inRangeOnly: false });
        expect(InvariantCommon.settingsFor(custom, { budget: 9, stepsPerSequence: 2 })).toMatchObject({ budget: 9, stepsPerSequence: 2 });
        custom.Settings.InRangeOnly = true;
        expect(InvariantCommon.settingsFor(custom).inRangeOnly).toBe(true);
        expect(InvariantCommon.settingsFor(ci, { inRangeOnly: true }).inRangeOnly).toBe(true);
    });

    it('picks a new seed each time for quick and deep, unless one is set', () => {
        const quick = suite();
        const seeds = new Set(Array.from({ length: 10 }, () => InvariantCommon.settingsFor(quick).seed));
        expect(seeds.size).toBeGreaterThan(1);
    });

    it('says what stops a suite from running', () => {
        const broken = suite();
        broken.Actions.push(InvariantSuite.newAction('gone', 'Deleted request'));
        broken.Rules = [
            { ...InvariantSuite.newRule('totals hold', 'orpheus.expect(1).toBe(1)'), Reads: [InvariantSuite.newStepRef('also-gone')] },
            InvariantSuite.newRule('totals hold'),
            InvariantSuite.newRule('empty'),
            InvariantSuite.newRule('  '),
        ];
        broken.Inputs = [{ Name: 'from', Generator: { Kind: 'fromPool', Pool: 'nowhere' } }];
        broken.Pools = [{ Name: 'empty', Variables: [] }];
        expect(InvariantCommon.problems(collectionWith(broken), broken)).toEqual([
            'The action "Deleted request" is no longer in the collection.',
            'The rule "totals hold" reads "also-gone", which is no longer in the collection.',
            'Two rules are called "totals hold".',
            'The rule "empty" has no code to check it.',
            'A rule has no name.',
            'The input "from" takes values from a pool "nowhere" the suite doesn\'t have.',
            'The pool "empty" collects no variables.',
        ]);

        const idle = suite();
        idle.Actions.forEach(action => (action.Weight = 0));
        expect(InvariantCommon.problems(collectionWith(idle), idle)).toEqual(['The suite has no actions to pick from.']);
        expect(InvariantCommon.problems(collectionWith(suite()), suite())).toEqual([]);
    });

    it('reads the rule names a script declares', () => {
        expect(InvariantCommon.ruleNames(`
            orpheus.invariant('money stays', () => {})
            orpheus.invariant("no negatives", () => {})
            orpheus.invariant(\`money stays\`, () => {})
            orpheus.test('not a rule', () => {})
        `)).toEqual(['money stays', 'no negatives']);
    });

    it('finds suites by id, then name, then name ignoring case', () => {
        const collection = collectionWith(suite('Money', 'a'), suite('money', 'b'), suite('Stock', 'c'));
        expect(InvariantCommon.matching(collection, 'c').map(s => s.Id)).toEqual(['c']);
        expect(InvariantCommon.matching(collection, 'Money').map(s => s.Id)).toEqual(['a']);
        expect(InvariantCommon.matching(collection, 'STOCK').map(s => s.Id)).toEqual(['c']);
        expect(InvariantCommon.matching(collection, 'MONEY').map(s => s.Id)).toEqual(['a', 'b']);
        expect(InvariantCommon.uniqueName(collection, 'Money')).toBe('Money 2');
    });

    it('lists every request a suite can send once', () => {
        const money = suite();
        money.Setup = [InvariantSuite.newStepRef('req-open')];
        expect(InvariantCommon.requestsOf(collectionWith(money), money).map(request => request.Id)).toEqual(['req-open', 'req-transfer']);
    });
});
