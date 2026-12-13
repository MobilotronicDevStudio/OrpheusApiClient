import { describe, expect, it } from 'vitest';
import { FailureSummary } from '@shared/invariants/failureSummary';
import { InputGenerators } from '@shared/invariants/inputGenerators';
import { NO_SERVER_ERRORS_RULE } from '@shared/invariants/invariantCommon';
import type { SuiteInput } from '@shared/models/api/invariantSuite';
import type { ExplorationFailure, ExplorationStepReport } from '@shared/types/explorationTypes';

const amount = { Kind: 'decimal', Min: 0.01, Max: 200, Places: 2 } as const;
const inputs: SuiteInput[] = [
    { Name: 'amount', Generator: amount },
    { Name: 'fromAccountId', Generator: { Kind: 'fromPool', Pool: 'accounts' } },
];

function step(overrides: Partial<ExplorationStepReport>): ExplorationStepReport {
    return { id: 1, kind: 'action', name: 'Transfer', requestId: 'r', inputs: {}, method: 'POST', url: '', status: 200, statusText: 'OK', durationMs: 1, ...overrides };
}

function failure(report: ExplorationStepReport[], overrides: Partial<ExplorationFailure> = {}): ExplorationFailure {
    return {
        rule: NO_SERVER_ERRORS_RULE, message: 'Transfer answered 500', steps: [], report,
        originalActions: 19, confirmations: { broke: 3, of: 3 }, reproducible: true, ...overrides,
    };
}

describe('InputGenerators.oddness', () => {
    it('names what makes a number awkward for its input', () => {
        expect([0.025, 0.001, 0, -0.01, 200.01, 50].map(value => InputGenerators.oddness(amount, value))).toEqual([
            { kind: 'extraDecimals', limit: 2 },
            { kind: 'extraDecimals', limit: 2 },
            { kind: 'zero' },
            { kind: 'negative' },
            { kind: 'aboveMax', limit: 200 },
            null,
        ]);
        expect(InputGenerators.oddness({ Kind: 'integer', Min: 5, Max: 9 }, 4)).toEqual({ kind: 'belowMin', limit: 5 });
        expect(InputGenerators.oddness({ Kind: 'integer', Min: 5, Max: 9 }, 1e-7)).toEqual({ kind: 'extraDecimals', limit: 0 });
    });

    it('names awkward text, and leaves other kinds alone', () => {
        const text = { Kind: 'string', MaxLength: 4 } as const;
        expect(['', '  ', 'abcde', 'Ünï', 'abc'].map(value => InputGenerators.oddness(text, value)?.kind ?? null))
            .toEqual(['empty', 'blank', 'tooLong', 'nonAscii', null]);
        expect(InputGenerators.oddness({ Kind: 'oneOf', Values: [0] }, 0)).toBeNull();
        expect(InputGenerators.oddness(amount, '0.025')).toBeNull();
    });
});

describe('FailureSummary', () => {
    const setup = step({ id: 0, kind: 'setup', name: 'Log in' });

    it('says what was sent and what came back, and which values were odd', () => {
        const broken = failure([setup, step({ inputs: { fromAccountId: '12345', amount: 0.025 }, status: 500, statusText: 'Internal Server Error' })], { originalActions: 19 });
        const words = FailureSummary.words(broken, FailureSummary.of(broken, inputs));
        expect(words).toEqual({
            headline: 'Transfer (fromAccountId = "12345", amount = 0.025) answered 500 Internal Server Error.',
            context: 'It was the first request after setup.',
            odd: ['amount = 0.025 has more decimal places than the 2 the input allows.'],
            range: 'amount = 0.025 is outside what the input allows: Transfer should reject it with a 4xx instead of failing.',
            confidence: "It broke again in all 3 replays, so it isn't chance.",
            shrink: 'The sequence that first broke it had 19 actions; only 1 is needed.',
        });
    });

    it('notices two pool inputs that picked the same value', () => {
        const pooled: SuiteInput[] = [...inputs, { Name: 'toAccountId', Generator: { Kind: 'fromPool', Pool: 'accounts' } }];
        const broken = failure([setup, step({ inputs: { fromAccountId: 'acc_1', toAccountId: 'acc_1', amount: 5 }, status: 500 })]);
        expect(FailureSummary.words(broken, FailureSummary.of(broken, pooled)).odd).toEqual(['toAccountId and fromAccountId are the same, "acc_1".']);
        const apart = failure([setup, step({ inputs: { fromAccountId: 'acc_1', toAccountId: 'acc_2' }, status: 500 })]);
        expect(FailureSummary.of(apart, pooled).odd).toEqual([]);
    });

    it('says whether a value outside the range was taken in, or every value was allowed', () => {
        const listBreaks = { probes: [{ name: 'List accounts', status: 500 }] };
        const accepted = failure([setup, step({ name: 'Deposit', inputs: { amount: 0.025 }, ...listBreaks })]);
        expect(FailureSummary.words(accepted, FailureSummary.of(accepted, inputs)).range)
            .toBe('Deposit took in amount = 0.025, outside what the input allows, and answered 200 instead of rejecting it with a 4xx.');

        const earlier = failure([setup, step({ name: 'Deposit', inputs: { amount: 0.025 } }), step({ name: 'Close', ...listBreaks })]);
        expect(FailureSummary.of(earlier, inputs).range).toEqual({ kind: 'acceptedEarlier', step: 'Deposit', values: ['amount = 0.025'], status: 200 });

        const allowed = failure([setup, step({ inputs: { fromAccountId: 'acc_1', amount: 5 }, status: 500 })]);
        expect(FailureSummary.words(allowed, FailureSummary.of(allowed, inputs)).range)
            .toBe('Every value sent was one the inputs allow, so requests a client may rightly send break it.');

        const rejected = failure([setup, step({ inputs: { amount: 0.025 }, status: 400 }), step({ name: 'Close', ...listBreaks })]);
        expect(FailureSummary.of(rejected, inputs).range).toBeNull();
        const noValues = failure([setup, step({ inputs: { fromAccountId: 'acc_1' }, status: 500 })]);
        expect(FailureSummary.of(noValues, inputs).range).toBeNull();
    });

    it('points at the probe that failed, and at what came before', () => {
        const broken = failure([
            setup,
            step({ id: 2, name: 'Open account' }),
            step({ id: 3, name: 'Deposit', probes: [{ name: 'List accounts', status: 200 }, { name: 'Get account', status: 503 }] }),
        ], { originalActions: 2, reproducible: false, confirmations: { broke: 1, of: 3 } });
        const facts = FailureSummary.of(broken, inputs);
        expect(facts.cause).toEqual({ kind: 'probe', probe: 'Get account', status: 503 });
        const words = FailureSummary.words(broken, facts);
        expect(words.headline).toBe('After Deposit, Get account answered 503.');
        expect(words.context).toBe('It came after Open account.');
        expect(words.confidence).toContain('only 1 of 3');
        expect(words.shrink).toBe('None of its 2 actions can be left out.');
    });

    it("quotes a rule's own message, and a setup that breaks on its own", () => {
        const rule = failure([setup, step({})], { rule: 'money', message: 'Expected 1 to be 2' });
        expect(FailureSummary.words(rule, FailureSummary.of(rule, [])).headline).toBe('After Transfer: Expected 1 to be 2');

        const down = failure([step({ kind: 'setup', name: 'Log in', status: 0, error: 'ECONNREFUSED' })], { originalActions: 0 });
        const words = FailureSummary.words(down, FailureSummary.of(down, []));
        expect([words.headline, words.context, words.shrink]).toEqual(['Log in got no response: ECONNREFUSED', 'It broke during setup, before any action ran.', 'Setup alone breaks it.']);
    });
});
