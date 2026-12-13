/**
 * Runs the command line against the storefront sample's mock API.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Cli } from '@/cli/cli';
import type { CliIo } from '@/cli/cliCommand';
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection';
import { ApiRequest } from '@shared/models/api/apiRequest';
import { ExecutionPlan } from '@shared/models/api/executionPlan';
import { setScript } from '../scriptHelpers';
import { startMockApi } from '../mockApi';
import { testScripts } from '../setup/testScripts';

const sample = path.resolve('samples/storefront');
const collection = path.join(sample, 'Storefront API.json');
const environment = path.join(sample, 'Local environment.postman.json');

let server: Awaited<ReturnType<typeof startMockApi>>;
let dir: string;
/** The sample environment, pointed at this file's mock API. */
let env: string[];

beforeAll(async () => {
    server = await startMockApi();
    env = ['-e', environment, '--env-var', `baseUrl=${server.url}`];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orpheus-cli-'));
});

afterAll(() => {
    server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
});

async function cli(args: string[], color = false) {
    let out = '';
    let err = '';
    const io: CliIo = { out: text => (out += text), err: text => (err += text), color, cwd: dir, scripts: testScripts };
    const code = await new Cli(io).run(args);
    return { code, out, err };
}

/** A one-folder collection whose scripts check and set variables. */
function writeCollection(name: string, postScript: string, preScript = '') {
    const col = new ApiCollection('Checks', '');
    const folder = new ApiCollectionFolder('Health');
    const request = new ApiRequest();
    request.Name = 'Health check';
    request.URL = '{{baseUrl}}/health';
    setScript(request, { preRequestScript: preScript, postRequestScript: postScript });
    folder.Requests.push(request);
    col.Folders.push(folder);
    const file = path.join(dir, name);
    fs.writeFileSync(file, col.toJSONString());
    return file;
}

/**
 * The sample with three plans: "Smoke" lists the open orders twice and then
 * quotes shipping, which fails; "Broken" also has a step whose request is
 * gone; and a second plan named "smoke" in another case.
 */
function writePlans(name: string) {
    const col = ApiCollection.fromJSON(fs.readFileSync(collection, 'utf8'));
    const orders = col.Folders.find(folder => folder.Name === 'Orders')!;
    const listOpen = orders.Requests.find(request => request.Name === 'List open orders')!;
    const quote = col.Folders.find(folder => folder.Name === 'Checkout')!.Requests.find(request => request.Name === 'Quote shipping')!;

    const smoke = new ExecutionPlan('Smoke', 'plan-smoke');
    smoke.Steps = [{ ...ExecutionPlan.newStep('request', listOpen.Id), Repeat: 2 }, ExecutionPlan.newStep('request', quote.Id)];
    smoke.Settings.StopOnFirstFailure = true;
    smoke.EnvironmentId = 'env-local';
    const broken = new ExecutionPlan('Broken', 'plan-broken');
    broken.Steps = [ExecutionPlan.newStep('request', listOpen.Id), ExecutionPlan.newStep('request', 'gone', 'Deleted')];
    broken.Variables.set('who', 'plan');
    col.ExecutionPlans = [smoke, broken, new ExecutionPlan('smoke', 'plan-lower')];
    const file = path.join(dir, name);
    fs.writeFileSync(file, col.toJSONString());
    return file;
}

describe('orpheus', () => {
    it('shows help and its version', async () => {
        expect((await cli([])).out).toContain('Usage: orpheus <command>');
        expect((await cli(['help', 'run'])).out).toContain('Usage: orpheus run <collection>');
        expect((await cli(['run', '--help'])).out).toContain('--env-var <name=value>');
        expect(await cli(['--version'])).toEqual({ code: 0, out: 'dev\n', err: '' });
    });

    it('runs a folder and exits with 0 when everything passed', async () => {
        const { code, out } = await cli(['run', collection, ...env, '--folder', 'Orders']);
        expect(code).toBe(0);
        expect(out).toContain('Storefront API / Orders (4 requests)');
        expect(out).toMatch(/PASS {2}Orders \/ List open orders {2}200 OK/);
        expect(out).toContain('✓ only open orders');
        expect(out).toContain('4 requests: 4 passed, 0 failed, 0 skipped');
        expect(out).not.toContain('\u001b[');
    });

    it('exits with 1 and lists the failures when a request fails', async () => {
        const { code, out } = await cli(['run', collection, ...env, '--folder', 'Checkout']);
        expect(code).toBe(1);
        expect(out).toMatch(/FAIL {2}Checkout \/ Quote shipping {2}404 Not Found/);
        expect(out).toContain('Failures\n  1. Checkout / Quote shipping\n       HTTP 404 Not Found');
        expect(out).toContain('2 requests: 0 passed, 2 failed, 0 skipped');
    });

    it('stops at the first failure with --bail', async () => {
        const { code, out } = await cli(['run', collection, ...env, '--folder', 'Checkout', '--bail']);
        expect(code).toBe(1);
        expect(out).toContain('SKIP  Checkout / Confirm payment');
        expect(out).toContain('0 passed, 1 failed, 1 skipped');
    });

    it('writes the reports it is asked for', async () => {
        const { code, out } = await cli([
            'run', collection, ...env, '--folder', 'Checkout',
            '-r', 'cli,junit,json,html', '--reporter-junit-export', 'out/results.xml', '--reporter-json-export', 'out/results.json',
        ]);
        expect(code).toBe(1);
        const junit = fs.readFileSync(path.join(dir, 'out/results.xml'), 'utf8');
        expect(junit).toContain('<testsuite name="Storefront API / Checkout" tests="2" failures="2"');
        expect(JSON.parse(fs.readFileSync(path.join(dir, 'out/results.json'), 'utf8')).totals).toMatchObject({ total: 2, failed: 2 });
        expect(fs.readFileSync(path.join(dir, 'orpheus-results.html'), 'utf8')).toMatch(/^<!doctype html>/i);
        expect(out).toContain(`Wrote ${path.join(dir, 'out/results.xml')}`);
    });

    it('prints nothing without the cli reporter', async () => {
        const { code, out } = await cli(['run', collection, ...env, '--folder', 'Orders', '-r', 'junit']);
        expect(code).toBe(0);
        expect(out).toBe('');
        expect(fs.existsSync(path.join(dir, 'orpheus-results.xml'))).toBe(true);
    });

    it('takes variables from --env-var and leaves them out of the exported environment', async () => {
        const file = writeCollection('vars.json', [
            "orpheus.test('token from CI', () => orpheus.expect(orpheus.resolve('token')).toBe('from-ci'));",
            "orpheus.environment.set('lastStatus', orpheus.response.status);",
        ].join('\n'));
        const { code, out } = await cli([
            'run', file, ...env, '--env-var', 'token=from-ci', '--env-var', 'extra=a=b', '--export-environment', 'env-after.json',
        ]);
        expect(code).toBe(0);
        expect(out).toContain('✓ token from CI');
        const saved = JSON.parse(fs.readFileSync(path.join(dir, 'env-after.json'), 'utf8'));
        expect(saved.Variables.lastStatus).toBe(200);
        expect(saved.Variables.pageSize).toBe('20');
        expect(saved.Variables).not.toHaveProperty('token');
        expect(saved.Variables).not.toHaveProperty('baseUrl');
        expect(saved.Variables).not.toHaveProperty('extra');
        expect(saved.Secrets ?? []).not.toContain('token');
    });

    it('runs once per data row', async () => {
        const file = writeCollection('data.json', "orpheus.test('has a page', () => orpheus.expect(orpheus.resolve('page')).toBeTruthy());");
        fs.writeFileSync(path.join(dir, 'rows.csv'), 'page\n1\n2\n');
        const { code, out } = await cli(['run', file, ...env, '-d', 'rows.csv']);
        expect(code).toBe(0);
        expect(out).toContain('Health / Health check (iteration 1)');
        expect(out).toContain('Health / Health check (iteration 2)');
        expect(out).toContain('2 requests: 2 passed');
    });

    it('colours the output for a terminal unless told not to', async () => {
        expect((await cli(['run', collection, ...env, '--folder', 'Orders'], true)).out).toContain('\u001b[32mPASS');
        expect((await cli(['run', collection, ...env, '--folder', 'Orders', '--no-color'], true)).out).not.toContain('\u001b[');
    });

    it.each([
        [['run'], 'Give exactly one collection file to run.'],
        [['run', 'missing.json'], 'does not exist'],
        [['run', collection, '--folder', 'Nope'], 'The collection has no folder "Nope".'],
        [['run', collection, '-r', 'xml'], 'Unknown reporter xml.'],
        [['run', collection, '--env-var', 'token'], '--env-var takes name=value, not "token".'],
        [['run', collection, '-n', '0'], '--iterations must be a whole number of at least 1'],
        [['run', collection, '--max-response-size', '0'], '--max-response-size must be a number above 0'],
        [['run', collection, '--colour'], "Unknown option '--colour'"],
        [['deploy'], 'Unknown command "deploy".'],
        [['run', collection, '--plan', 'Smoke', '--folder', 'Orders'], 'Give --plan or --folder, not both'],
        [['run', collection, '--plan', 'Smoke'], 'The collection has no plan "Smoke". It has no plans.'],
        [['run', collection, '--plan-var', 'a=1'], '--plan-var needs --plan.'],
        [['run', collection, '--strict'], '--strict needs --plan.'],
        [['run', collection, '--parallel', '--serial'], 'Give --parallel or --serial, not both.'],
        [['run', collection, '--bail', '--no-bail'], 'Give --bail or --no-bail, not both.'],
        [['run', collection, '--delay', 'soon'], '--delay must be a whole number of at least 0, not "soon"'],
        [['plans'], 'Give exactly one collection file.'],
    ])('exits with 2 for %j', async (args, message) => {
        const { code, out, err } = await cli(args as string[]);
        expect(code).toBe(2);
        expect(out).toBe('');
        expect(err).toContain(message);
        expect(err).toContain('Run "orpheus help" for usage.');
    });

    it('runs a plan with its own settings, and notes the environment it uses in the app', async () => {
        const file = writePlans('plans.json');
        const { code, out, err } = await cli(['run', file, ...env, '--plan', 'Smoke']);
        expect(code).toBe(1);
        expect(out).toContain('Storefront API / Smoke (3 requests)');
        expect(out).toContain('PASS  Orders / List open orders (step 1)');
        expect(out).toContain('PASS  Orders / List open orders (step 1, repeat 2)');
        expect(out).toContain('FAIL  Checkout / Quote shipping (step 2)');
        expect(err).toBe('');

        const withoutEnv = await cli(['run', file, '--env-var', `baseUrl=${server.url}`, '--plan', 'plan-smoke', '-r', 'junit']);
        expect(withoutEnv.err).toContain('note: plan "Smoke" uses an environment from the app; pass it with -e <file>.');
        const junit = fs.readFileSync(path.join(dir, 'orpheus-results.xml'), 'utf8');
        expect(junit).toContain('<testsuites name="Storefront API / Smoke"');
        expect(junit).toContain('name="List open orders (step 1, repeat 2)"');
    });

    it('lets the command line override a plan', async () => {
        const file = writePlans('override.json');
        const { code, out } = await cli(['run', file, ...env, '--plan', 'Smoke', '--no-bail', '-n', '2', '--delay', '1']);
        expect(code).toBe(1);
        expect(out).toContain('(6 requests)');
        expect(out).toContain('Quote shipping (step 2, iteration 2)');
        expect(out).toContain('6 requests: 4 passed, 2 failed, 0 skipped');
    });

    it('skips broken steps, and fails on them with --strict', async () => {
        const file = writePlans('broken.json');
        const lenient = await cli(['run', file, ...env, '--plan', 'broken', '--plan-var', 'who=cli']);
        expect(lenient.code).toBe(0);
        expect(lenient.out).toContain('SKIP  Deleted (step 2)');
        expect(lenient.out).toContain('Request no longer exists');
        expect(lenient.err).toContain('warning: plan "Broken" has 1 step whose request or folder no longer exists; skipping them.');

        const strict = await cli(['run', file, ...env, '--plan', 'Broken', '--strict']);
        expect(strict.code).toBe(1);
        expect(strict.err).toContain('failing (--strict)');
    });

    it('asks for the id when a name fits more than one plan', async () => {
        const file = writePlans('ambiguous.json');
        const { code, err } = await cli(['run', file, '--plan', 'SMOKE']);
        expect(code).toBe(2);
        expect(err).toContain('More than one plan is called "SMOKE"; give its id. Plans:\n  plan-smoke  Smoke\n  plan-lower  smoke');
    });

    it('lists the plans of a collection', async () => {
        const file = writePlans('list.json');
        const { code, out } = await cli(['plans', file]);
        expect(code).toBe(0);
        expect(out.split('\n')[0]).toMatch(/^ID\s+NAME\s+STEPS\s+MODE\s+ITERATIONS$/);
        expect(out).toMatch(/plan-broken\s+Broken\s+2 \(1 broken\)\s+serial\s+1/);
        const json = JSON.parse((await cli(['plans', file, '--json'])).out);
        expect(json.map((plan: { id: string }) => plan.id)).toEqual(['plan-smoke', 'plan-broken', 'plan-lower']);
        expect((await cli(['plans', collection])).out).toBe('Storefront API has no execution plans.\n');
    });

    it('explains how to run a Postman collection', async () => {
        fs.writeFileSync(path.join(dir, 'postman.json'), JSON.stringify({ info: { name: 'P', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] }));
        const { code, err } = await cli(['run', 'postman.json']);
        expect(code).toBe(2);
        expect(err).toContain('is a Postman collection. Import it into Orpheus');
    });
});
