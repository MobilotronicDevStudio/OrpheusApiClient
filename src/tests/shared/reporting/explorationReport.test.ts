import { describe, expect, it } from 'vitest';
import { ExplorationReport } from '@shared/reporting/explorationReport';
import type { ExplorationResult } from '@shared/types/explorationTypes';

const base: ExplorationResult = {
    suiteId: 's', suiteName: 'Money', collectionName: 'Bank & Co', seed: 4, outcome: 'passed',
    calls: 0, sequences: 0, rulesChecked: 0, durationMs: 1500, replayed: [],
};

describe('ExplorationReport.junit', () => {
    it('lists each saved failure replayed, and no exploring case for a replay-only run', () => {
        const xml = new ExplorationReport({
            ...base,
            replayed: [
                { id: 'a', rule: 'money', stillBroken: true, message: 'expected <1> to be 2' },
                { id: 'b', rule: 'no overdraft', stillBroken: false },
            ],
        }).junit();
        expect(xml).toContain('<testsuites name="Bank &amp; Co / Money" tests="2" failures="1" errors="0" skipped="0" time="1.500">');
        expect(xml).toContain('name="saved failure of &quot;money&quot;" time="0.000"><failure type="InvariantBroken" message="expected &lt;1&gt; to be 2"/>');
        expect(xml).toContain('name="saved failure of &quot;no overdraft&quot;" time="0.000"/>');
        expect(xml).not.toContain('explore (seed');
    });

    it('passes a clean exploration, and errors one that could not go on', () => {
        const clean = new ExplorationReport({ ...base, calls: 500, sequences: 25, rulesChecked: 480, outcome: 'stopped' }).junit();
        expect(clean).toContain('name="explore (seed 4)" time="1.500"><system-out>500 calls, 25 sequences, 480 rules checked, stopped early.</system-out>');
        expect(clean).toContain('tests="1" failures="0" errors="0"');

        const failed = new ExplorationReport({ ...base, outcome: 'error', error: 'The rules script failed' }).junit();
        expect(failed).toContain('<error type="ExplorationError" message="The rules script failed"/>');
        expect(failed).toContain('tests="1" failures="0" errors="1"');
    });
});

describe('ExplorationReport.traceText', () => {
    it('numbers the steps, with their inputs and status', () => {
        const step = { id: 1, requestId: 'r', method: 'POST', url: '', statusText: '', durationMs: 1 };
        expect(ExplorationReport.traceText([
            { ...step, kind: 'setup', name: 'Reset', inputs: {}, status: 200 },
            { ...step, kind: 'action', name: 'Transfer', inputs: { from: 'acc_1', amount: 5 }, status: 0, error: 'refused' },
        ])).toBe(' 1  POST Reset (setup)  200\n 2  POST Transfer  from="acc_1" amount=5  refused');
    });
});
