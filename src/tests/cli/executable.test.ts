/**
 * Runs the built standalone executable against the storefront sample. It only
 * runs with ORPHEUS_EXECUTABLE=1, after `pnpm build:cli`, which CI does.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockApi } from '../mockApi';

const built = fs.existsSync('dist-cli') ? fs.readdirSync('dist-cli').find(name => /^orpheus-.+-(x64|arm64)(\.exe)?$/.test(name)) : undefined;
const enabled = process.env.ORPHEUS_EXECUTABLE === '1';
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));

describe.skipIf(!enabled)('the orpheus executable', () => {
    let server: Awaited<ReturnType<typeof startMockApi>>;
    let dir: string;
    let executable: string;

    beforeAll(async () => {
        if (!built) throw new Error('No executable in dist-cli. Run pnpm build:cli first.');
        server = await startMockApi();
        // A folder of its own, so the executable can't lean on anything in the repo.
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orpheus-exe-'));
        executable = path.join(dir, built);
        fs.copyFileSync(path.join('dist-cli', built), executable);
        fs.chmodSync(executable, 0o755);
        for (const file of ['Storefront API.json', 'Local environment.postman.json']) {
            fs.copyFileSync(path.join('samples/storefront', file), path.join(dir, file));
        }
    });

    afterAll(() => {
        server?.stop();
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
    });

    function orpheus(...args: string[]): Promise<{ code: number | null; out: string; err: string }> {
        return new Promise((resolve, reject) => {
            const child = spawn(executable, args, { cwd: dir, env: { ...process.env, NO_COLOR: '1' } });
            let out = '';
            let err = '';
            child.stdout.on('data', chunk => (out += chunk));
            child.stderr.on('data', chunk => (err += chunk));
            child.on('error', reject);
            child.on('close', code => resolve({ code, out, err }));
        });
    }

    const run = (...args: string[]) =>
        orpheus('run', 'Storefront API.json', '-e', 'Local environment.postman.json', '--env-var', `baseUrl=${server.url}`, ...args);

    it('knows its version', async () => {
        expect(await orpheus('--version')).toEqual({ code: 0, out: `${version}\n`, err: '' });
    });

    it('exits with 0 when everything passed, and exits promptly', async () => {
        const started = Date.now();
        const { code, out } = await run('--folder', 'Orders');
        expect(code).toBe(0);
        expect(out).toContain('4 requests: 4 passed, 0 failed, 0 skipped');
        expect(Date.now() - started).toBeLessThan(10_000);
    }, 30_000);

    it('exits with 1 and writes the JUnit report when requests fail', async () => {
        const { code } = await run('--folder', 'Checkout', '-r', 'cli,junit');
        expect(code).toBe(1);
        expect(fs.readFileSync(path.join(dir, 'orpheus-results.xml'), 'utf8')).toContain('failures="2"');
    }, 30_000);

    it('runs scripts on its embedded worker', async () => {
        const { code, out } = await run('--folder', 'Worker checks', '--export-environment', 'after.json');
        expect(code).toBe(1);
        expect(out).toMatch(/PASS {2}Worker checks \/ Slow script \(5 s\)/);
        expect(out).toContain('The script was stopped after 10 seconds.');
        expect(out).toContain('The script ran out of memory.');
        const saved = JSON.parse(fs.readFileSync(path.join(dir, 'after.json'), 'utf8'));
        expect(saved.Variables.lastHealthCheck).toMatch(/^\d{4}-\d\d-\d\dT/);
    }, 60_000);

    it('exits with 2 for a missing file', async () => {
        const { code, err } = await orpheus('run', 'missing.json');
        expect(code).toBe(2);
        expect(err).toContain('does not exist');
    });
});
