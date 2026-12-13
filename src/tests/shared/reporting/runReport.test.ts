import { describe, expect, it } from 'vitest';
import { RunReport } from '@shared/reporting/runReport';
import type { CollectionRunResult, RequestRunResult } from '@shared/types/collectionRunTypes';
import type { ApiResponse } from '@shared/api/apiRequestRunner';

function result(name: string, folderPath: string[], response: Partial<ApiResponse>, extra: Partial<RequestRunResult> = {}): RequestRunResult {
    return {
        index: 0,
        requestName: name,
        folderPath,
        response: { success: true, status: 200, statusText: 'OK', headers: {}, ...response } as ApiResponse,
        durationMs: 120,
        skipped: false,
        ...extra,
    };
}

function run(results: RequestRunResult[], iterations = 1): CollectionRunResult {
    return {
        collectionName: 'Storefront API',
        mode: 'serial',
        totalRequests: results.length,
        passed: results.filter(r => !r.skipped && r.response.success).length,
        failed: results.filter(r => !r.skipped && !r.response.success).length,
        skipped: results.filter(r => r.skipped).length,
        totalDurationMs: 2500,
        results,
        iterations,
    } as CollectionRunResult;
}

/** Tags balance, and text and attributes hold no raw `<` or stray `&`. */
function expectWellFormed(xml: string) {
    const body = xml.replace(/^<\?xml[^?]*\?>\s*/, '');
    const stack: string[] = [];
    let last = 0;
    for (const match of body.matchAll(/<(\/?)([\w-]+)((?:\s+[\w-]+="[^"<]*")*)\s*(\/?)>/g)) {
        const text = body.slice(last, match.index);
        expect(text).not.toMatch(/<|&(?!(?:amp|lt|gt|quot|apos);)/);
        expect(match[3]).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos);)/);
        const [, closing, tag, , selfClosing] = match;
        if (closing) expect(stack.pop()).toBe(tag);
        else if (!selfClosing) stack.push(tag);
        last = match.index! + match[0].length;
    }
    expect(body.slice(last).trim()).toBe('');
    expect(stack).toEqual([]);
}

describe('JUnit report', () => {
    const sample = run([
        result('Health check', [], {}),
        result('List open orders', ['Orders'], {
            success: false,
            testScriptResult: { success: false, logs: ['page 1'], tests: [
                { name: 'returns 200', passed: true },
                { name: 'only open orders', passed: false, error: 'expected "closed" to be "open"' },
            ] },
        }),
        result('Quote shipping', ['Checkout'], { success: false, status: 404, statusText: 'Not Found' }),
        result('Endless loop', ['Worker checks'], {
            success: false, status: 0, statusText: 'Pre-Request Script Failed', error: 'The script was stopped after 10 seconds.',
        }),
        result('Cancel order', ['Orders'], {}, { skipped: true, skipReason: 'Skipped after a failure' }),
    ]);

    it('groups requests into a suite per folder', () => {
        const xml = new RunReport(sample).junit();
        expect(xml).toContain('<testsuites name="Storefront API" tests="5" failures="2" errors="1" skipped="1" time="2.500">');
        expect(xml).toContain('<testsuite name="Storefront API / Orders" tests="2" failures="1" errors="0" skipped="1"');
        expect(xml).toContain('<testsuite name="Storefront API" tests="1" failures="0" errors="0" skipped="0" time="0.120">');
        expect(xml).toContain('<testcase classname="Storefront API" name="Health check" time="0.120"/>');
    });

    it('lists the failed tests in the failure', () => {
        const xml = new RunReport(sample).junit();
        expect(xml).toContain('<failure type="AssertionError" message="Test failed: only open orders">only open orders: expected &quot;closed&quot; to be &quot;open&quot;</failure>');
        expect(xml).toContain('<system-out>page 1</system-out>');
    });

    it('fails an error status and reports a request that never completed as an error', () => {
        const xml = new RunReport(sample).junit();
        expect(xml).toContain('<failure type="StatusError" message="HTTP 404 Not Found">HTTP 404 Not Found</failure>');
        expect(xml).toContain('<error type="RequestError" message="The script was stopped after 10 seconds.">The script was stopped after 10 seconds.</error>');
        expect(xml).toContain('<skipped message="Skipped after a failure"/>');
    });

    it('names each iteration when there is more than one', () => {
        const xml = new RunReport(run([
            result('Health check', [], {}, { iteration: 0 }),
            result('Health check', [], {}, { iteration: 1 }),
        ], 2)).junit();
        expect(xml).toContain('name="Health check (iteration 1)"');
        expect(xml).toContain('name="Health check (iteration 2)"');
    });

    it('escapes what it embeds and drops characters XML cannot hold', () => {
        const xml = new RunReport(run([
            result('Search <"a" & \'b\'>', ['R&D'], {
                success: false,
                status: 0,
                error: 'bad \u0001byte & <tag>',
            }),
        ])).junit();
        expect(xml).toContain('name="Search &lt;&quot;a&quot; &amp; &apos;b&apos;&gt;"');
        expect(xml).toContain('message="bad byte &amp; &lt;tag&gt;"');
        expect(xml).not.toContain('\u0001');
        expectWellFormed(xml);
    });

    it('produces well-formed XML', () => {
        expectWellFormed(new RunReport(sample).junit());
    });
});

describe('reports of a plan run', () => {
    const planRun = {
        ...run([
            result('Health check', [], {}, { stepIndex: 0, repeat: 1 }),
            result('Health check', [], {}, { index: 1, stepIndex: 0, repeat: 2 }),
            result('Health check', [], {}, { index: 2, stepIndex: 2, repeat: 1 }),
            result('Deleted', [], {}, { index: 3, stepIndex: 3, skipped: true, skipReason: 'Request no longer exists' }),
        ]),
        planId: 'plan-1',
        planName: 'Smoke',
    };

    it('titles the run by its plan', () => {
        expect(RunReport.title(planRun)).toBe('Storefront API / Smoke');
        expect(RunReport.title({ ...run([]), folderPath: ['Orders'] })).toBe('Storefront API / Orders');
        expect(RunReport.title(run([]))).toBe('Storefront API');
    });

    it('keeps the test cases of one request in several steps apart', () => {
        const xml = new RunReport(planRun).junit();
        expect(xml).toContain('<testsuites name="Storefront API / Smoke"');
        expect(xml).toContain('classname="Storefront API / Smoke" name="Health check (step 1)"');
        expect(xml).toContain('name="Health check (step 1, repeat 2)"');
        expect(xml).toContain('name="Health check (step 3)"');
        expect(xml).toContain('name="Deleted (step 4)" time="0.120"><skipped message="Request no longer exists"/>');
        expectWellFormed(xml);
    });

    it('names the plan and each step in the JSON report', () => {
        const json = new RunReport(planRun).json() as any;
        expect([json.plan, json.planId]).toEqual(['Smoke', 'plan-1']);
        expect(json.requests.map((r: any) => [r.step, r.repeat])).toEqual([[1, 1], [1, 2], [3, 1], [4, 1]]);
        expect('plan' in (new RunReport(run([result('Health check', [], {})])).json() as any)).toBe(false);
    });

    it('adds a step column to the HTML report', () => {
        const html = new RunReport(planRun).html();
        expect(html).toContain('<h1>Storefront API / Smoke</h1>');
        expect(html).toContain('<th>Step</th>');
        expect(html).toContain('step 1, repeat 2');
        expect(new RunReport(run([])).html()).not.toContain('<th>Step</th>');
    });
});
