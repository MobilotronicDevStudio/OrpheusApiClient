/**
 * Prints a run to the terminal: one line per request as it finishes, then a
 * summary that lists the failures again, since a long CI log scrolls them away.
 */

import type { CollectionRunProgress, CollectionRunResult } from '../shared/types/collectionRunTypes';
import { RunReport } from '../shared/reporting/runReport';
import { ConsolePaint } from './consolePaint';

export class ConsoleReporter {
    //#region private
    private readonly paint: ConsolePaint;
    private readonly failures: { label: string; problems: string[] }[] = [];

    private static requestLabel(progress: Pick<CollectionRunProgress, 'requestName' | 'folderPath' | 'iteration' | 'stepIndex' | 'repeat'>, iterations: number): string {
        const name = [...progress.folderPath, progress.requestName].join(' / ');
        const qualifiers = [RunReport.stepLabel(progress), iterations > 1 ? `iteration ${progress.iteration + 1}` : ''].filter(Boolean);
        return qualifiers.length ? `${name} (${qualifiers.join(', ')})` : name;
    }

    private static problems(progress: CollectionRunProgress): string[] {
        if (progress.skipReason) return [progress.skipReason];
        const failedTests = progress.tests.filter(test => !test.passed);
        const lines = failedTests.map(test => `${test.name}: ${test.error ?? 'failed'}`);
        if (progress.error) lines.unshift(progress.error);
        if (!lines.length && !progress.success) lines.push(`HTTP ${progress.status} ${progress.statusText}`.trim());
        return lines;
    }
    //#endregion

    //#region constructor
    constructor(
        private readonly write: (text: string) => void,
        color: boolean,
        private readonly iterations: number,
    ) {
        this.paint = new ConsolePaint(color);
    }
    //#endregion

    //#region public
    public static duration(ms: number): string {
        return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
    }

    start(title: string, total: number): void {
        this.write(`${this.paint.bold(title)} ${this.paint.dim(`(${total} ${total === 1 ? 'request' : 'requests'})`)}\n\n`);
    }

    request(progress: CollectionRunProgress): void {
        const paint = this.paint;
        const label = ConsoleReporter.requestLabel(progress, this.iterations);
        const state = progress.skipReason ? paint.yellow('SKIP') : progress.success ? paint.green('PASS') : paint.red('FAIL');
        const status = progress.skipReason || !progress.status ? '' : `  ${progress.status} ${progress.statusText}`.trimEnd();
        this.write(`  ${state}  ${label}${status}  ${paint.dim(ConsoleReporter.duration(progress.durationMs))}\n`);

        for (const test of progress.tests) {
            if (test.passed) this.write(`        ${paint.green('✓')} ${paint.dim(test.name)}\n`);
        }
        if (progress.success) return;
        const reasons = ConsoleReporter.problems(progress);
        for (const line of reasons) this.write(`        ${progress.skipReason ? paint.dim(line) : paint.red(`✗ ${line}`)}\n`);
        if (!progress.skipReason) this.failures.push({ label, problems: reasons });
    }

    finish(run: CollectionRunResult, written: string[]): void {
        const paint = this.paint;
        if (this.failures.length) {
            this.write(`\n${paint.bold('Failures')}\n`);
            this.failures.forEach((failure, i) => {
                this.write(`  ${i + 1}. ${failure.label}\n`);
                for (const line of failure.problems) this.write(`       ${paint.red(line)}\n`);
            });
        }
        const counts = [
            paint.green(`${run.passed} passed`),
            run.failed ? paint.red(`${run.failed} failed`) : `${run.failed} failed`,
            run.skipped ? paint.yellow(`${run.skipped} skipped`) : `${run.skipped} skipped`,
        ].join(', ');
        this.write(`\n${run.totalRequests} ${run.totalRequests === 1 ? 'request' : 'requests'}: ${counts} ${paint.dim(`in ${ConsoleReporter.duration(run.totalDurationMs)}`)}\n`);
        for (const file of written) this.write(`${paint.dim('Wrote')} ${file}\n`);
    }
    //#endregion
}
