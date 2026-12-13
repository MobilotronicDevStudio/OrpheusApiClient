import { describe, expect, it } from 'vitest';
import type { TraceInput, TraceStep } from '@shared/models/api/invariantSuite';
import { SequenceShrinker } from '@shared/invariants/sequenceShrinker';

const step = (id: number, name: string, inputs: Record<string, TraceInput> = {}, kind: TraceStep['Kind'] = 'action'): TraceStep =>
    ({ Id: id, Kind: kind, RequestId: name, Name: name, Inputs: inputs });
const from = (stepId: number): TraceInput => ({ Pool: 'accounts', FromStep: stepId, Variable: 'accountId' });
const names = (steps: TraceStep[]) => steps.map(s => s.Name);

/** A replay that breaks while the steps contain the given names in order, cut at the last of them. */
function breaksWith(...needed: string[]) {
    const replays: TraceStep[][] = [];
    const replay = async (steps: TraceStep[]) => {
        replays.push(steps);
        let at = -1;
        for (const name of needed) {
            at = steps.findIndex((s, i) => i > at && s.Name === name);
            if (at < 0) return null;
        }
        return steps.slice(0, at + 1);
    };
    return { replay, replays };
}

describe('SequenceShrinker', () => {
    const sequence = [
        step(0, 'reset', {}, 'setup'),
        step(1, 'open A'),
        step(2, 'get A', { id: from(1) }),
        step(3, 'open B'),
        step(4, 'list'),
        step(5, 'transfer B to B', { from: from(3), to: from(3) }),
        step(6, 'close A', { id: from(1) }),
        step(7, 'list'),
    ];

    it('cuts the sequence down to the steps the failure needs, keeping setup', async () => {
        const { replay } = breaksWith('open B', 'transfer B to B');
        const { steps } = await SequenceShrinker.shrink(sequence, replay, { maxAttempts: 100 });
        expect(names(steps)).toEqual(['reset', 'open B', 'transfer B to B']);
    });

    it('never tries a sequence that refers to a removed step', async () => {
        const { replay, replays } = breaksWith('open B', 'transfer B to B');
        await SequenceShrinker.shrink(sequence, replay, { maxAttempts: 100 });
        for (const candidate of replays) {
            const ids = new Set(candidate.map(s => s.Id));
            for (const s of candidate) {
                for (const input of Object.values(s.Inputs)) if ('FromStep' in input) expect(ids.has(input.FromStep)).toBe(true);
            }
        }
    });

    it('lists what depends on a step, transitively', () => {
        const chain = [step(1, 'a'), step(2, 'b', { x: from(1) }), step(3, 'c', { x: from(2) }), step(4, 'd')];
        expect(SequenceShrinker.dependents(chain, 1)).toEqual([2, 3]);
        expect(SequenceShrinker.dependents(chain, 4)).toEqual([]);
    });

    it('settles for what it has after the most attempts allowed', async () => {
        const { replay, replays } = breaksWith('transfer B to B');
        const { steps, attempts } = await SequenceShrinker.shrink(sequence, replay, { maxAttempts: 2 });
        expect(attempts).toBe(2);
        expect(replays).toHaveLength(2);
        expect(steps.length).toBeLessThanOrEqual(sequence.length);
    });

    it('leaves a sequence alone when nothing can go', async () => {
        const short = [step(0, 'reset', {}, 'setup'), step(1, 'boom')];
        const { replay } = breaksWith('boom');
        const { steps } = await SequenceShrinker.shrink(short, replay, { maxAttempts: 100 });
        expect(steps).toEqual(short);
    });

    it('stops early when asked', async () => {
        const { replay, replays } = breaksWith('transfer B to B');
        await SequenceShrinker.shrink(sequence, replay, { maxAttempts: 100, stopped: () => true });
        expect(replays).toHaveLength(0);
    });
});
