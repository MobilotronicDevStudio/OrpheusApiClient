/**
 * Renders a finished collection run as an exportable report.
 *
 * JSON is for machines (diffing between runs), JUnit XML is what CI systems
 * read test results from, and HTML is a single self-contained file a person
 * can open or attach to a ticket.
 */

import type { CollectionRunResult, RequestRunResult } from '../types/collectionRunTypes';
import type { ScriptTestResult } from '../scripting/scriptContext';
import { ReportMarkup } from './reportMarkup';

interface JunitTotals {
    tests: number;
    skipped: number;
    errors: number;
    failures: number;
    time: string;
}

export class RunReport {
    //#region private
    private readonly run: CollectionRunResult;

    private static testsFor(result: RequestRunResult): ScriptTestResult[] {
        return result.response.testScriptResult?.tests ?? [];
    }

    private static resultRow(result: RequestRunResult, withSteps: boolean): string {
        const escape = ReportMarkup.escapeHtml;
        const tests = RunReport.testsFor(result);
        const state = result.skipped ? 'skipped' : result.response.success ? 'pass' : 'fail';
        const label = result.skipped ? 'Skipped' : result.response.success ? 'Pass' : 'Fail';

        const detail = [
            result.response.error ? `<div class="error">${escape(result.response.error)}</div>` : '',
            result.skipReason ? `<div class="muted">${escape(result.skipReason)}</div>` : '',
            tests.length
                ? `<ul class="tests">${tests
                      .map(
                          test =>
                              `<li class="${test.passed ? 'pass' : 'fail'}">${escape(test.name)}` +
                              (test.error ? ` — <span class="error">${escape(test.error)}</span>` : '') +
                              `</li>`,
                      )
                      .join('')}</ul>`
                : '',
        ].join('');

        return `
      <tr class="row-${state}">
        <td>${result.index + 1}</td>
        ${withSteps ? `<td class="muted">${escape(RunReport.stepLabel(result))}</td>` : ''}
        <td><span class="badge ${state}">${label}</span></td>
        <td>${escape(result.requestName)}</td>
        <td class="muted">${escape(result.folderPath.join(' / ')) || '—'}</td>
        <td>${result.skipped ? '—' : escape(result.response.status)}</td>
        <td>${result.skipped ? '—' : ReportMarkup.duration(result.durationMs)}</td>
      </tr>
      ${detail ? `<tr class="detail"><td></td><td colspan="${withSteps ? 6 : 5}">${detail}</td></tr>` : ''}`;
    }

    private static junitOutcome(result: RequestRunResult): string {
        const escape = ReportMarkup.escapeXml;
        if (result.skipped) return `<skipped message="${escape(result.skipReason)}"/>`;
        if (result.response.success) return '';

        const failedTests = RunReport.testsFor(result).filter(test => !test.passed);
        if (failedTests.length) {
            const message = failedTests.length === 1 ? `Test failed: ${failedTests[0].name}` : `${failedTests.length} tests failed`;
            const details = failedTests.map(test => `${test.name}: ${test.error ?? 'failed'}`).join('\n');
            return `<failure type="AssertionError" message="${escape(message)}">${escape(details)}</failure>`;
        }

        const { status, statusText, error } = result.response;
        // Status 0 means nothing came back: the request or a script failed outright.
        if (!status) return `<error type="RequestError" message="${escape(error ?? statusText)}">${escape(error)}</error>`;
        const message = `HTTP ${status}${statusText ? ` ${statusText}` : ''}`;
        return `<failure type="StatusError" message="${escape(message)}">${escape(error ?? message)}</failure>`;
    }

    /** The request's script logs, which CI shows next to the test case. */
    private static junitOutput(result: RequestRunResult): string {
        const logs = [
            ...(result.response.preRequestScriptResult?.logs ?? []),
            ...(result.response.testScriptResult?.logs ?? []),
        ];
        return logs.length ? `<system-out>${ReportMarkup.escapeXml(logs.join('\n'))}</system-out>` : '';
    }

    private static junitTotals(results: RequestRunResult[]): JunitTotals {
        return {
            tests: results.length,
            skipped: results.filter(r => r.skipped).length,
            errors: results.filter(r => !r.skipped && !r.response.success && !r.response.status).length,
            failures: results.filter(r => !r.skipped && !r.response.success && !!r.response.status).length,
            time: ReportMarkup.junitSeconds(results.reduce((sum, r) => sum + r.durationMs, 0)),
        };
    }

    private static junitAttributes(totals: JunitTotals): string {
        return `tests="${totals.tests}" failures="${totals.failures}" errors="${totals.errors}" skipped="${totals.skipped}" time="${totals.time}"`;
    }

    /** Each folder is a test suite, named under the run. */
    private junitSuites(): Map<string, RequestRunResult[]> {
        const base = this.run.planName !== undefined ? RunReport.title(this.run) : this.run.collectionName;
        const suites = new Map<string, RequestRunResult[]>();
        for (const result of this.run.results) {
            const name = [base, ...result.folderPath].join(' / ');
            suites.set(name, [...(suites.get(name) ?? []), result]);
        }
        return suites;
    }

    private junitCase(suiteName: string, result: RequestRunResult): string {
        const escape = ReportMarkup.escapeXml;
        const multipleIterations = (this.run.iterations ?? 1) > 1;
        // A plan can run one request in several steps, so the step keeps the names apart.
        const qualifiers = [RunReport.stepLabel(result), multipleIterations ? `iteration ${(result.iteration ?? 0) + 1}` : ''].filter(Boolean);
        const caseName = qualifiers.length ? `${result.requestName} (${qualifiers.join(', ')})` : result.requestName;
        const inner = RunReport.junitOutcome(result) + RunReport.junitOutput(result);
        const open = `    <testcase classname="${escape(suiteName)}" name="${escape(caseName)}" time="${ReportMarkup.junitSeconds(result.durationMs)}"`;
        return inner ? `${open}>${inner}</testcase>` : `${open}/>`;
    }
    //#endregion

    //#region constructor
    constructor(run: CollectionRunResult) {
        this.run = run;
    }
    //#endregion

    //#region public
    /** What ran: the collection, then the plan or the folder. */
    public static title(run: Pick<CollectionRunResult, 'collectionName' | 'folderPath' | 'planName'>): string {
        if (run.planName !== undefined) return `${run.collectionName} / ${run.planName}`;
        return run.folderPath?.length ? `${run.collectionName} / ${run.folderPath.join(' / ')}` : run.collectionName;
    }

    /** The step a result came from, from 1, and its repeat when the step repeats; empty outside a plan. */
    public static stepLabel(result: Pick<RequestRunResult, 'stepIndex' | 'repeat'>): string {
        if (result.stepIndex === undefined) return '';
        return `step ${result.stepIndex + 1}${result.repeat && result.repeat > 1 ? `, repeat ${result.repeat}` : ''}`;
    }

    /**
     * The machine-readable report.
     *
     * Response bodies are deliberately excluded; a run over a large collection
     * would produce a file too big to be useful, and the interesting part is the
     * status, timing, and assertion outcome.
     */
    public json(): unknown {
        const run = this.run;
        return {
            collection: run.collectionName,
            folder: run.folderPath?.join(' / '),
            ...(run.planId !== undefined ? { plan: run.planName, planId: run.planId } : {}),
            mode: run.mode,
            iterations: run.iterations ?? 1,
            generatedAt: new Date().toISOString(),
            totals: {
                total: run.totalRequests,
                passed: run.passed,
                failed: run.failed,
                skipped: run.skipped,
                durationMs: Math.round(run.totalDurationMs),
            },
            requests: run.results.map(result => ({
                index: result.index,
                iteration: result.iteration ?? 0,
                name: result.requestName,
                folder: result.folderPath.join(' / '),
                ...(result.stepIndex !== undefined ? { step: result.stepIndex + 1, repeat: result.repeat ?? 1 } : {}),
                skipped: result.skipped,
                skipReason: result.skipReason,
                status: result.response.status,
                statusText: result.response.statusText,
                success: result.response.success,
                durationMs: Math.round(result.durationMs),
                error: result.response.error,
                url: result.response.resolvedRequest?.url,
                method: result.response.resolvedRequest?.method,
                tests: RunReport.testsFor(result).map(test => ({
                    name: test.name,
                    passed: test.passed,
                    error: test.error,
                })),
            })),
        };
    }

    /**
     * A standalone HTML report.
     *
     * Everything is inlined (no external stylesheet or script), so the file works
     * from a mail attachment or a CI artifact with no network access. The palette
     * follows the viewer's colour scheme rather than assuming a light background.
     */
    public html(): string {
        const run = this.run;
        const escape = ReportMarkup.escapeHtml;
        const title = RunReport.title(run);
        const withSteps = run.planId !== undefined;

        return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Orpheus run report — ${escape(title)}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #ffffff; --fg: #1f2328; --muted: #6b7280; --border: #d0d7de;
    --pass: #1a7f37; --fail: #cf222e; --skip: #9a6700; --panel: #f6f8fa;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0d1117; --fg: #e6edf3; --muted: #8b949e; --border: #30363d;
      --pass: #3fb950; --fail: #f85149; --skip: #d29922; --panel: #161b22;
    }
  }
  body { margin: 0; padding: 32px; background: var(--bg); color: var(--fg);
         font: 14px/1.5 -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .sub { color: var(--muted); margin-bottom: 24px; }
  .totals { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 24px; }
  .tile { background: var(--panel); border: 1px solid var(--border); border-radius: 8px;
          padding: 12px 16px; min-width: 96px; }
  .tile .n { font-size: 22px; font-weight: 600; }
  .tile .k { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; min-width: 640px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
  .muted { color: var(--muted); }
  .badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; }
  .badge.pass { color: var(--pass); border: 1px solid var(--pass); }
  .badge.fail { color: var(--fail); border: 1px solid var(--fail); }
  .badge.skipped { color: var(--skip); border: 1px solid var(--skip); }
  tr.detail td { padding-top: 0; border-bottom: 1px solid var(--border); }
  .error { color: var(--fail); }
  ul.tests { margin: 4px 0 0; padding-left: 18px; }
  ul.tests li.pass { color: var(--pass); }
  ul.tests li.fail { color: var(--fail); }
</style>
</head>
<body>
  <h1>${escape(title)}</h1>
  <div class="sub">
    ${escape(run.mode)} run · ${run.iterations ?? 1} iteration${(run.iterations ?? 1) === 1 ? '' : 's'}
    · ${escape(new Date().toLocaleString())}
  </div>

  <div class="totals">
    <div class="tile"><div class="n">${run.totalRequests}</div><div class="k">Total</div></div>
    <div class="tile"><div class="n" style="color:var(--pass)">${run.passed}</div><div class="k">Passed</div></div>
    <div class="tile"><div class="n" style="color:var(--fail)">${run.failed}</div><div class="k">Failed</div></div>
    <div class="tile"><div class="n" style="color:var(--skip)">${run.skipped}</div><div class="k">Skipped</div></div>
    <div class="tile"><div class="n">${ReportMarkup.duration(run.totalDurationMs)}</div><div class="k">Duration</div></div>
  </div>

  <div class="scroll">
    <table>
      <thead>
        <tr><th>#</th>${withSteps ? '<th>Step</th>' : ''}<th>Result</th><th>Request</th><th>Folder</th><th>Status</th><th>Time</th></tr>
      </thead>
      <tbody>${run.results.map(result => RunReport.resultRow(result, withSteps)).join('')}</tbody>
    </table>
  </div>
</body>
</html>`;
    }

    /**
     * A JUnit XML report, the format CI systems read test results from.
     *
     * Each folder is a test suite and each request a test case, so CI lists one
     * line per request. A request passes or fails exactly as it does in the
     * runner; its failed tests are listed in the failure.
     */
    public junit(): string {
        const escape = ReportMarkup.escapeXml;
        const body = [...this.junitSuites()].map(([name, results]) => {
            const cases = results.map(result => this.junitCase(name, result));
            return `  <testsuite name="${escape(name)}" ${RunReport.junitAttributes(RunReport.junitTotals(results))}>\n${cases.join('\n')}\n  </testsuite>`;
        });

        const totals = { ...RunReport.junitTotals(this.run.results), time: ReportMarkup.junitSeconds(this.run.totalDurationMs) };
        return [
            '<?xml version="1.0" encoding="UTF-8"?>',
            `<testsuites name="${escape(RunReport.title(this.run))}" ${RunReport.junitAttributes(totals)}>`,
            ...body,
            '</testsuites>',
            '',
        ].join('\n');
    }
    //#endregion
}
