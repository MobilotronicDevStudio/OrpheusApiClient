import { spawn } from 'node:child_process';
import path from 'node:path';

export interface SampleApi {
    url: string;
    stop(): void;
}

/**
 * Starts a sample API on a free port, so test files running in parallel
 * each get their own. The server prints `... on <port>` once it listens.
 */
async function startSampleApi(script: string, env: Record<string, string> = {}): Promise<SampleApi> {
    const server = spawn(process.execPath, [path.resolve(script)], {
        stdio: 'pipe',
        env: { ...process.env, ...env, PORT: '0' },
    });
    const port = await new Promise<string>((resolve, reject) => {
        server.once('error', reject);
        server.stdout!.on('data', (chunk: Buffer) => {
            const match = / on (\d+)/.exec(chunk.toString());
            if (match) resolve(match[1]);
        });
    });
    return { url: `http://127.0.0.1:${port}`, stop: () => server.kill() };
}

export function startMockApi(): Promise<SampleApi> {
    return startSampleApi('samples/storefront/mockApi.mjs');
}

/** The ledger sample, with the planted bugs given (`all`, `none` or a comma list). */
export function startLedgerApi(bugs = 'all'): Promise<SampleApi> {
    return startSampleApi('samples/ledger/ledgerApi.mjs', { BUGS: bugs });
}
