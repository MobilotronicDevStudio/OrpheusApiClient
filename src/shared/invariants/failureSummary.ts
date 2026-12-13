import type { SuiteInput } from '../models/api/invariantSuite';
import type { ExplorationFailure, ExplorationStepReport } from '../types/explorationTypes';
import { InputGenerators, type OddValue } from './inputGenerators';
import { NO_SERVER_ERRORS_RULE } from './invariantCommon';

/** What made the rule break, as far as the report shows it. */
export type BreakCause =
    | { kind: 'status'; status: number; statusText: string }
    | { kind: 'noResponse'; error: string }
    | { kind: 'probe'; probe: string; status: number }
    | { kind: 'rule'; message: string };

export type OddInput =
    | (OddValue & { name: string; value: unknown })
    /** Two inputs of the step picked the same value from a pool, such as a transfer from an account to itself. */
    | { kind: 'sameAs'; name: string; value: unknown; other: string };

/**
 * What the values the inputs allow say about the failure: an API should
 * reject a value outside them with a 4xx, so taking one in points at missing
 * validation, while a failure on allowed values alone is a bug in its logic.
 */
export type RangeFinding =
    /** The breaking step sent values outside the range and got a 2xx or 3xx. */
    | { kind: 'accepted'; step: string; values: string[]; status: number }
    /** The breaking step sent values outside the range and failed, instead of answering 4xx. */
    | { kind: 'notRejected'; step: string; values: string[] }
    /** An earlier step sent values outside the range and they were taken in. */
    | { kind: 'acceptedEarlier'; step: string; values: string[]; status: number }
    | { kind: 'allInRange' };

/** A broken rule read for a person: the step it broke on, why, and what was odd about it. */
export interface FailureFacts {
    /** The step the rule broke on: the last one of the shortest sequence. */
    step: ExplorationStepReport;
    /** The actions sent before it, after setup, by name. */
    earlier: string[];
    cause: BreakCause;
    /** The step's generated values that were edge cases for their inputs. */
    odd: OddInput[];
    /** Actions in the shortest sequence, the breaking one included. */
    needed: number;
    /** Null when no action had made-up values, or the only ones outside the range were rejected. */
    range: RangeFinding | null;
}

/** One line per thing a person wants to know about a broken rule, in English, for the command line and CI. */
export interface FailureWords {
    headline: string;
    context: string;
    odd: string[];
    range: string | null;
    confidence: string;
    shrink: string;
}

const SHOWN_VALUE_LENGTH = 40;

/** Reads a failure's report the way a person asks about it: what was sent, what came back, and how sure it is. */
export class FailureSummary {
    //#region private
    private static causeOf(failure: ExplorationFailure, step: ExplorationStepReport): BreakCause {
        if (failure.rule !== NO_SERVER_ERRORS_RULE) return { kind: 'rule', message: failure.message };
        if (step.status === 0) return { kind: 'noResponse', error: step.error ?? 'no response' };
        if (step.status >= 500) return { kind: 'status', status: step.status, statusText: step.statusText };
        const probe = step.probes?.find(candidate => candidate.status === 0 || candidate.status >= 500);
        if (probe) return { kind: 'probe', probe: probe.name, status: probe.status };
        return { kind: 'rule', message: failure.message };
    }

    private static valueText(value: unknown): string {
        const text = JSON.stringify(value) ?? String(value);
        return text.length > SHOWN_VALUE_LENGTH ? `${text.slice(0, SHOWN_VALUE_LENGTH)}…` : text;
    }

    /** Inputs filled from one pool that got the same value, each pair named once. */
    private static samePicks(step: ExplorationStepReport, inputs: SuiteInput[]): OddInput[] {
        const pooled = Object.entries(step.inputs).filter(([name]) => inputs.find(input => input.Name === name)?.Generator.Kind === 'fromPool');
        return pooled.flatMap(([name, value], index) => {
            const other = pooled.slice(0, index).find(([, earlier]) => earlier === value);
            return other ? [{ kind: 'sameAs' as const, name, value, other: other[0] }] : [];
        });
    }

    /** The step's made-up values that break a bound of their input, as `name = value`. */
    private static outside(step: ExplorationStepReport, inputs: SuiteInput[]): string[] {
        return Object.entries(step.inputs)
            .filter(([name, value]) => {
                const input = inputs.find(candidate => candidate.Name === name);
                return !!input && InputGenerators.outsideRange(input.Generator, value);
            })
            .map(([name, value]) => `${name} = ${FailureSummary.valueText(value)}`);
    }

    private static rangeOf(report: ExplorationStepReport[], inputs: SuiteInput[]): RangeFinding | null {
        const actions = report.filter(step => step.kind === 'action');
        const breaking = report.at(-1)!;
        if (breaking.kind !== 'action') return null;
        const taken = (status: number) => status >= 200 && status < 400;

        const values = FailureSummary.outside(breaking, inputs);
        if (values.length && taken(breaking.status)) return { kind: 'accepted', step: breaking.name, values, status: breaking.status };
        if (values.length && (breaking.status === 0 || breaking.status >= 500)) return { kind: 'notRejected', step: breaking.name, values };

        for (const step of actions.slice(0, -1).reverse()) {
            const earlier = FailureSummary.outside(step, inputs);
            if (earlier.length && taken(step.status)) return { kind: 'acceptedEarlier', step: step.name, values: earlier, status: step.status };
        }
        if (actions.some(step => FailureSummary.outside(step, inputs).length)) return null;

        const madeUp = actions.some(step => Object.keys(step.inputs).some(name => {
            const kind = inputs.find(input => input.Name === name)?.Generator.Kind;
            return !!kind && kind !== 'fromPool';
        }));
        return madeUp ? { kind: 'allInRange' } : null;
    }

    private static rangeText(range: RangeFinding): string {
        const one = range.kind === 'allInRange' || range.values.length === 1;
        const taken = (step: string, values: string[], status: number) =>
            `${step} took in ${values.join(', ')}, outside what the ${one ? 'input allows' : 'inputs allow'}, and answered ${status} instead of rejecting ${one ? 'it' : 'them'} with a 4xx.`;
        switch (range.kind) {
            case 'accepted':
                return taken(range.step, range.values, range.status);
            case 'notRejected':
                return `${range.values.join(', ')} ${one ? 'is outside what the input allows' : 'are outside what the inputs allow'}: ${range.step} should reject ${one ? 'it' : 'them'} with a 4xx instead of failing.`;
            case 'acceptedEarlier':
                return `Earlier, ${taken(range.step, range.values, range.status)}`;
            case 'allInRange':
                return "Every value sent was one the inputs allow, so requests a client may rightly send break it.";
        }
    }

    private static oddText(odd: OddInput): string {
        const value = `${odd.name} = ${FailureSummary.valueText(odd.value)}`;
        switch (odd.kind) {
            case 'sameAs': return `${odd.name} and ${odd.other} are the same, ${FailureSummary.valueText(odd.value)}.`;
            case 'extraDecimals': return `${value} has more decimal places than the ${odd.limit} the input allows.`;
            case 'belowMin': return `${value} is below the input's minimum, ${odd.limit}.`;
            case 'aboveMax': return `${value} is above the input's maximum, ${odd.limit}.`;
            case 'zero': return `${value} is zero.`;
            case 'negative': return `${value} is negative.`;
            case 'empty': return `${odd.name} is empty text.`;
            case 'blank': return `${odd.name} is only spaces.`;
            case 'tooLong': return `${odd.name} is longer than the input's ${odd.limit} characters.`;
            case 'nonAscii': return `${value} has accents or emoji.`;
        }
    }
    //#endregion

    //#region public
    /** The step as a person reads it: its name, then its values. */
    public static stepText(step: Pick<ExplorationStepReport, 'name' | 'inputs'>): string {
        const inputs = Object.entries(step.inputs).map(([name, value]) => `${name} = ${FailureSummary.valueText(value)}`);
        return inputs.length ? `${step.name} (${inputs.join(', ')})` : step.name;
    }

    /** @throws {Error} when the failure's report is empty, which a finished exploration never gives. */
    public static of(failure: ExplorationFailure, inputs: SuiteInput[]): FailureFacts {
        const step = failure.report.at(-1);
        if (!step) throw new Error('The failure has no steps.');
        const earlier = failure.report.slice(0, -1).filter(candidate => candidate.kind === 'action').map(candidate => candidate.name);
        const odd = Object.entries(step.inputs).flatMap<OddInput>(([name, value]) => {
            const input = inputs.find(candidate => candidate.Name === name);
            const oddness = input ? InputGenerators.oddness(input.Generator, value) : null;
            return oddness ? [{ name, value, ...oddness }] : [];
        }).concat(FailureSummary.samePicks(step, inputs));
        return {
            step,
            earlier,
            cause: FailureSummary.causeOf(failure, step),
            odd,
            needed: failure.report.filter(candidate => candidate.kind === 'action').length,
            range: FailureSummary.rangeOf(failure.report, inputs),
        };
    }

    public static words(failure: ExplorationFailure, facts: FailureFacts): FailureWords {
        const { cause, step, earlier, needed } = facts;
        const sent = FailureSummary.stepText(step);
        const headline = cause.kind === 'status' ? `${sent} answered ${cause.status}${cause.statusText ? ` ${cause.statusText}` : ''}.`
            : cause.kind === 'noResponse' ? `${sent} got no response: ${cause.error}`
            : cause.kind === 'probe' ? `After ${sent}, ${cause.probe} ${cause.status ? `answered ${cause.status}` : 'got no response'}.`
            : `After ${sent}: ${cause.message}`;

        const context = step.kind === 'setup' ? 'It broke during setup, before any action ran.'
            : earlier.length ? `It came after ${earlier.join(', ')}.`
            : 'It was the first request after setup.';

        const { broke, of } = failure.confirmations;
        const confidence = failure.reproducible
            ? `It broke again in all ${of} replays, so it isn't chance.`
            : `It broke again in only ${broke} of ${of} replays, so it may depend on timing or on data from earlier requests.`;

        const shrink = needed === 0 ? 'Setup alone breaks it.'
            : failure.originalActions > needed
            ? `The sequence that first broke it had ${failure.originalActions} actions; only ${needed} ${needed === 1 ? 'is' : 'are'} needed.`
            : `None of its ${needed} action${needed === 1 ? '' : 's'} can be left out.`;

        return {
            headline,
            context,
            odd: facts.odd.map(FailureSummary.oddText),
            range: facts.range && FailureSummary.rangeText(facts.range),
            confidence,
            shrink,
        };
    }
    //#endregion
}
