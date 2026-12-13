import type { TraceStep } from '../models/api/invariantSuite';

/**
 * Replays a candidate sequence. Returns the steps up to the one where the
 * rule broke again, or null when it held, or the candidate couldn't run.
 */
export type ShrinkReplay = (steps: TraceStep[]) => Promise<TraceStep[] | null>;

export interface ShrinkOptions {
    /** Most replays to try before settling for what was found. */
    maxAttempts: number;
    /** Checked between replays; true stops shrinking early. */
    stopped?: () => boolean;
}

export const DEFAULT_SHRINK_ATTEMPTS = 200;

/**
 * Cuts a sequence that broke a rule down to a shorter one that still breaks
 * it. Removes chunks of actions, halving the chunk size whenever no chunk can
 * go, down to single actions. Setup steps always stay. Removing an action
 * also removes every action that used a value it produced, so a candidate
 * never refers to a step that isn't there.
 */
export class SequenceShrinker {
    //#region private
    /** The action ids that must go with these: the ones using a value they produced, transitively. */
    private static withDependents(steps: TraceStep[], removed: Set<number>): Set<number> {
        const all = new Set(removed);
        for (const step of steps) {
            if (all.has(step.Id) || step.Kind === 'setup') continue;
            const usesRemoved = Object.values(step.Inputs).some(input => 'FromStep' in input && all.has(input.FromStep));
            if (usesRemoved) all.add(step.Id);
        }
        return all;
    }
    //#endregion

    //#region public
    public static dependents(steps: TraceStep[], id: number): number[] {
        return [...SequenceShrinker.withDependents(steps, new Set([id]))].filter(other => other !== id);
    }

    public static async shrink(steps: TraceStep[], replay: ShrinkReplay, options: ShrinkOptions): Promise<{ steps: TraceStep[]; attempts: number }> {
        let current = steps;
        let attempts = 0;
        const actionsOf = (sequence: TraceStep[]) => sequence.filter(step => step.Kind === 'action');
        let chunk = Math.max(1, Math.floor(actionsOf(current).length / 2));

        while (chunk >= 1) {
            let removedAny = false;
            for (let start = 0; start < actionsOf(current).length; start += chunk) {
                if (attempts >= options.maxAttempts || options.stopped?.()) return { steps: current, attempts };
                const chosen = new Set(actionsOf(current).slice(start, start + chunk).map(step => step.Id));
                const removed = SequenceShrinker.withDependents(current, chosen);
                const candidate = current.filter(step => !removed.has(step.Id));
                if (!actionsOf(candidate).length) continue;

                attempts++;
                const broke = await replay(candidate);
                if (broke) {
                    current = broke;
                    removedAny = true;
                    // The next chunk now starts where this one did.
                    start -= chunk;
                }
            }
            if (!removedAny) {
                if (chunk === 1) break;
                chunk = Math.floor(chunk / 2);
            }
        }
        return { steps: current, attempts };
    }
    //#endregion
}
