/**
 * The collection runner has to work without Electron, since the command line
 * uses it too. These tests follow its imports and run it in plain Node.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCollection } from '@/backend/api/collectionRunner';
import { NodeHttpExecutor } from '@/backend/api/nodeHttpExecutor';
import { testScripts } from '../../setup/testScripts';
import { ApiCollection } from '@shared/models/api/apiCollection';
import { PostmanImporter } from '@shared/importExport/postmanConverter';
import { startMockApi } from '../../mockApi';

const sample = (file: string) => fs.readFileSync(path.join('samples/storefront', file), 'utf8');

/** Every module a file imports, following relative imports only. */
function importsOf(file: string, seen = new Set<string>()): Set<string> {
    if (seen.has(file)) return seen;
    seen.add(file);
    const source = fs.readFileSync(file, 'utf8');
    const specifiers = [
        ...source.matchAll(/^\s*(?:import|export)\s(?:[^'"]*?from\s+)?['"]([^'"]+)['"]/gm),
        ...source.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g),
    ].map(match => match[1]);
    for (const specifier of specifiers) {
        if (!specifier.startsWith('.')) {
            seen.add(specifier);
            continue;
        }
        const base = path.resolve(path.dirname(file), specifier);
        const resolved = [`${base}.ts`, path.join(base, 'index.ts')].find(candidate => fs.existsSync(candidate));
        if (resolved) importsOf(resolved, seen);
    }
    return seen;
}

describe('headless collection runner', () => {
    it('does not import Electron', () => {
        const imports = importsOf(path.resolve('src/backend/api/collectionRunner.ts'));
        expect([...imports].filter(name => name === 'electron' || name.endsWith('mainProcessHttpExecutor.ts') || name.endsWith('ntlmHttpExecutor.ts'))).toEqual([]);
    });

    let server: Awaited<ReturnType<typeof startMockApi>>;
    beforeAll(async () => {
        server = await startMockApi();
    });
    afterAll(() => {
        server.stop();
    });

    async function runFolder(folder: string) {
        const requests = new NodeHttpExecutor();
        const environment = PostmanImporter.importEnvironmentText(sample('Local environment.postman.json'));
        environment.Variables.set('baseUrl', server.url);
        try {
            return await runCollection(
                ApiCollection.fromJSON(sample('Storefront API.json')),
                environment,
                { mode: 'serial', folderPath: [folder] },
                { requests, scripts: testScripts },
            );
        } finally {
            requests.destroy();
        }
    }

    it('runs requests and their scripts in plain Node', async () => {
        const run = await runFolder('Orders');
        expect(run.results.map(r => [r.requestName, r.response.status])).toEqual([
            ['List open orders', 200],
            ['Get order', 200],
            ['Create order', 201],
            ['Cancel order', 200],
        ]);
        expect(run.failed).toBe(0);
        expect(run.results[0].response.testScriptResult?.tests.every(test => test.passed)).toBe(true);
    });

    it('reports failing requests', async () => {
        const run = await runFolder('Checkout');
        expect(run.results.map(r => r.response.status)).toEqual([404, 404]);
        expect(run.failed).toBe(2);
    });
});
