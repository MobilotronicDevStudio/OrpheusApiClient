/**
 * Renders a finished exploration as JUnit XML, so CI lists a broken rule
 * and each saved failure next to its other tests.
 */

import { FailureSummary } from '../invariants/failureSummary';
import type { SuiteInput } from '../models/api/invariantSuite';
import type { ExplorationResult, ExplorationStepReport } from '../types/explorationTypes';
import { ReportMarkup } from './reportMarkup';

interface JunitCase {
    xml: string;
    failed: boolean;
    error: boolean;
}

export class ExplorationReport {
    //#region private
    private readonly result: ExplorationResult;
    private readonly inputs: SuiteInput[];

    private static inputText(value: unknown): string {
        return JSON.stringify(value) ?? String(value);
    }

    private get title(): string {
        return `${this.result.collectionName} / ${this.result.suiteName}`;
    }

    /** One case per saved failure replayed, failed when the rule still breaks. */
    private replayCases(): JunitCase[] {
        const escape = ReportMarkup.escapeXml;
        return this.result.replayed.map(replayed => {
            const name = `saved failure of "${replayed.rule}"`;
            const open = `    <testcase classname="${escape(this.title)}" name="${escape(name)}" time="0.000"`;
            return replayed.stillBroken
                ? { xml: `${open}><failure type="InvariantBroken" message="${escape(replayed.message ?? replayed.rule)}"/></testcase>`, failed: true, error: false }
                : { xml: `${open}/>`, failed: false, error: false };
        });
    }

    /** The exploring case; none for a replay-only run. */
    private exploreCase(): JunitCase | undefined {
        const result = this.result;
        if (!result.sequences && !result.failure && result.outcome !== 'error') return undefined;

        const escape = ReportMarkup.escapeXml;
        const open = `    <testcase classname="${escape(this.title)}" name="${escape(`explore (seed ${result.seed})`)}" time="${ReportMarkup.junitSeconds(result.durationMs)}"`;
        const failure = result.failure;
        if (failure) {
            const words = FailureSummary.words(failure, FailureSummary.of(failure, this.inputs));
            const details = [words.headline, words.context, ...words.odd, ...(words.range ? [words.range] : []), words.confidence, words.shrink, '', ExplorationReport.traceText(failure.report)].join('\n');
            const message = `${failure.rule}: ${words.headline}`;
            return { xml: `${open}><failure type="InvariantBroken" message="${escape(message)}">${escape(details)}</failure></testcase>`, failed: true, error: false };
        }
        if (result.outcome === 'error') {
            return { xml: `${open}><error type="ExplorationError" message="${escape(result.error)}"/></testcase>`, failed: false, error: true };
        }
        const out = `${result.calls} calls, ${result.sequences} sequences, ${result.rulesChecked} rules checked${result.outcome === 'stopped' ? ', stopped early' : ''}.`;
        return { xml: `${open}><system-out>${escape(out)}</system-out></testcase>`, failed: false, error: false };
    }
    //#endregion

    //#region constructor
    constructor(result: ExplorationResult, inputs: SuiteInput[] = []) {
        this.result = result;
        this.inputs = inputs;
    }
    //#endregion

    //#region public
    /** The sequence as CI shows it: one numbered line per step, with its inputs and status. */
    public static traceText(report: ExplorationStepReport[]): string {
        return report.map((step, index) => {
            const inputs = Object.entries(step.inputs).map(([name, value]) => `${name}=${ExplorationReport.inputText(value)}`).join(' ');
            const status = step.status === 0 ? (step.error ?? 'failed') : String(step.status);
            const name = step.kind === 'setup' ? `${step.name} (setup)` : step.name;
            return `${String(index + 1).padStart(2)}  ${step.method} ${name}${inputs ? `  ${inputs}` : ''}  ${status}`;
        }).join('\n');
    }

    /**
     * A JUnit XML report of the exploration: one test case per saved failure
     * replayed, and one for exploring, which fails when a rule broke and errors
     * when the exploration couldn't go on.
     */
    public junit(): string {
        const escape = ReportMarkup.escapeXml;
        const explored = this.exploreCase();
        const cases = [...this.replayCases(), ...(explored ? [explored] : [])];
        const totals = `tests="${cases.length}" failures="${cases.filter(c => c.failed).length}" errors="${cases.filter(c => c.error).length}" skipped="0" time="${ReportMarkup.junitSeconds(this.result.durationMs)}"`;
        return [
            '<?xml version="1.0" encoding="UTF-8"?>',
            `<testsuites name="${escape(this.title)}" ${totals}>`,
            `  <testsuite name="${escape(this.title)}" ${totals}>`,
            ...cases.map(c => c.xml),
            '  </testsuite>',
            '</testsuites>',
            '',
        ].join('\n');
    }
    //#endregion
}
