/**
 * Runs `orpheus explore` and `orpheus suites` against the ledger sample.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Cli } from '@/cli/cli';
import type { CliIo } from '@/cli/cliCommand';
import { ApiCollection } from '@shared/models/api/apiCollection';
import { SampleApi, startLedgerApi } from '../mockApi';
import { testScripts } from '../setup/testScripts';

const sample = path.resolve('samples/ledger');
const collection = path.join(sample, 'Ledger API.json');
const environment = path.join(sample, 'Local environment.postman.json');

let buggy: SampleApi;
let clean: SampleApi;
let dir: string;

beforeAll(async () => {
    [buggy, clean] = await Promise.all([startLedgerApi('self-transfer'), startLedgerApi('none')]);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orpheus-explore-'));
});

afterAll(() => {
    buggy.stop();
    clean.stop();
    fs.rmSync(dir, { recursive: true, force: true });
});

async function cli(args: string[]) {
    let out = '';
    let err = '';
    const io: CliIo = { out: text => (out += text), err: text => (err += text), color: false, cwd: dir, scripts: testScripts };
    const code = await new Cli(io).run(args);
    return { code, out, err };
}

const against = (api: SampleApi) => ['-e', environment, '--env-var', `baseUrl=${api.url}`];

/** A copy of the sample to write saved failures into. */
function copyOfSample(): string {
    const file = path.join(dir, `ledger-${Math.random().toString(36).slice(2)}.json`);
    fs.copyFileSync(collection, file);
    return file;
}

describe('orpheus explore', { timeout: 30_000 }, () => {
    it('refuses an environment that does not allow exploration', async () => {
        const { code, err } = await cli(['explore', collection, ...against(clean)]);
        expect(code).toBe(2);
        expect(err).toContain("doesn't allow exploration");
    });

    it('runs with an Orpheus environment that allows it', async () => {
        const file = path.join(dir, 'allowed.json');
        fs.writeFileSync(file, JSON.stringify({ Id: 'e', Name: 'Local', Variables: { baseUrl: clean.url, owner: 'Ada', deposit: 1, amount: 1 }, AllowExploration: true }));
        const { code, out } = await cli(['explore', collection, '-e', file, '--seed', '3', '--budget', '200']);
        expect(code).toBe(0);
        expect(out).toContain('PASSED');
    });

    it('exits with 1 and prints the cut-down sequence when a rule breaks', async () => {
        const { code, out } = await cli(['explore', collection, ...against(buggy), '--allow-exploration', '--seed', '7']);
        expect(code).toBe(1);
        expect(out).toContain('BROKEN  money is never created or destroyed');
        expect(out).toMatch(/1 {2}Reset \(setup\) {2}200/);
        expect(out).toMatch(/Transfer {2}fromAccount="acc_1" toAccount="acc_1"/);
        expect(out).toContain('pass --seed 7');
    });

    it('finds the self-transfer with only allowed values, and says so', async () => {
        const { code, out } = await cli(['explore', collection, ...against(buggy), '--allow-exploration', '--seed', '7', '--in-range']);
        expect(code).toBe(1);
        expect(out).toContain('Every value sent was one the inputs allow');
    });

    it('prints the result as JSON', async () => {
        const { code, out } = await cli(['explore', collection, ...against(buggy), '--allow-exploration', '--seed', '7', '--json']);
        expect(code).toBe(1);
        const result = JSON.parse(out);
        expect(result).toMatchObject({ suiteName: 'Money', seed: 7, outcome: 'broken', failure: { rule: 'money is never created or destroyed', reproducible: true } });
    });

    it('writes the broken rule and its sequence as JUnit for CI', async () => {
        const { code } = await cli(['explore', collection, ...against(buggy), '--allow-exploration', '--seed', '7', '--json', '--junit', 'reports/explore.xml']);
        expect(code).toBe(1);
        const xml = fs.readFileSync(path.join(dir, 'reports/explore.xml'), 'utf8');
        expect(xml).toContain('<testsuites name="Ledger API / Money" tests="1" failures="1" errors="0"');
        expect(xml).toContain('name="explore (seed 7)"');
        expect(xml).toContain('message="money is never created or destroyed: ');
        expect(xml).toMatch(/POST Transfer {2}fromAccount=&quot;acc_1&quot; toAccount=&quot;acc_1&quot;/);
    });

    it('saves a failure, then replays it against a fixed API', async () => {
        const file = copyOfSample();
        const found = await cli(['explore', file, ...against(buggy), '--allow-exploration', '--seed', '7', '--save-failures']);
        expect(found.code).toBe(1);
        const saved = ApiCollection.fromJSON(fs.readFileSync(file, 'utf8')).InvariantSuites[0].SavedFailures;
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({ Rule: 'money is never created or destroyed', Seed: 7 });

        const stillBroken = await cli(['explore', file, ...against(buggy), '--allow-exploration', '--replay-only']);
        expect(stillBroken.code).toBe(1);
        expect(stillBroken.out).toContain('STILL BROKEN');

        const fixed = await cli(['explore', file, ...against(clean), '--allow-exploration', '--replay-only']);
        expect(fixed.code).toBe(0);
        expect(fixed.out).toContain('FIXED');
        expect(fixed.out).not.toContain('--seed');
    });

    it('rejects a preset it does not know, and a suite that is not there', async () => {
        const preset = await cli(['explore', collection, ...against(clean), '--allow-exploration', '--preset', 'warp']);
        expect(preset.code).toBe(2);
        expect(preset.err).toContain('--preset must be quick, ci or deep');

        const suite = await cli(['explore', collection, ...against(clean), '--allow-exploration', '--suite', 'Stock']);
        expect(suite.code).toBe(2);
        expect(suite.err).toContain('The collection has no suite "Stock". Suites:\n  ledger-suite-money  Money');
    });

    it('exits with 2 when the code of a rule fails, an old one-script suite included', async () => {
        const file = copyOfSample();
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        data.InvariantSuites[0].Rules = 'orpheus.probes.missing.data';
        fs.writeFileSync(file, JSON.stringify(data));
        const { code, out } = await cli(['explore', file, ...against(clean), '--allow-exploration', '--seed', '1']);
        expect(code).toBe(2);
        expect(out).toContain('ERROR  The code of the rule "Rules" failed');
    });
});

describe('orpheus suites', () => {
    it('lists the suites with their rules', async () => {
        const { code, out } = await cli(['suites', collection]);
        expect(code).toBe(0);
        expect(out).toMatch(/ledger-suite-money +Money +4 +3 +quick +0/);
    });

    it('prints JSON', async () => {
        const { out } = await cli(['suites', collection, '--json']);
        expect(JSON.parse(out)).toEqual([{
            id: 'ledger-suite-money',
            name: 'Money',
            actions: 4,
            rules: ['money is never created or destroyed', 'no balance is negative', 'a closed account stays empty'],
            preset: 'quick',
            savedFailures: 0,
            problems: [],
        }]);
    });

    it('is in the help', async () => {
        const { out } = await cli(['help']);
        expect(out).toContain('explore <collection>');
        expect((await cli(['help', 'explore'])).out).toContain('--allow-exploration');
    });
});
