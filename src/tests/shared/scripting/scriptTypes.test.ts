/**
 * Keeps the editor's `orpheus` declarations in step with the sandbox: every
 * member that exists at run time is declared, and typical scripts type-check
 * cleanly, the way the editor checks them.
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import ts from 'typescript';
import { ORPHEUS_DTS } from '@shared/scripting/scriptTypes';
import { runTestScript } from '@shared/scripting/requestScripts';
import { inProcessScripts } from '@shared/scripting/scriptRunner';
import { VariableScopes } from '@shared/api/variableScopes';

/** Checks a script the way the editor does: checked JavaScript, ES2022 lib, not strict. */
function diagnosticsFor(script: string): string[] {
    const files: Record<string, string> = { '/orpheus.d.ts': ORPHEUS_DTS, '/script.js': script };
    const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ESNext,
        allowJs: true,
        checkJs: true,
        lib: ['lib.es2022.d.ts'],
        noEmit: true,
        strict: false,
        noImplicitAny: false,
        types: [],
    };
    const host = ts.createCompilerHost(options);
    const libDir = path.dirname(ts.getDefaultLibFilePath(options));
    host.getDefaultLibLocation = () => libDir;
    const readLib = host.getSourceFile.bind(host);
    host.getSourceFile = (name, version) =>
        files[name] !== undefined ? ts.createSourceFile(name, files[name], version) : readLib(name, version);
    host.fileExists = name => files[name] !== undefined || ts.sys.fileExists(name);
    host.readFile = name => files[name] ?? ts.sys.readFile(name);

    const program = ts.createProgram(['/orpheus.d.ts', '/script.js'], options, host);
    return ts.getPreEmitDiagnostics(program)
        .map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

describe('editor declarations for orpheus', () => {
    it('declare every member the sandbox provides', async () => {
        const result = await runTestScript(`
            orpheus.log(Object.keys(orpheus).join(','));
            orpheus.log(Object.keys(orpheus.environment).join(','));
            const e = orpheus.expect(1);
            orpheus.log(Object.keys(e).filter(k => k !== 'not').join(','));
        `, { url: 'https://x.test', method: 'GET', headers: {} },
        { status: 200, statusText: 'OK', data: {}, headers: {} }, new VariableScopes(), inProcessScripts);
        expect(result.success).toBe(true);

        const [helper, scope, matchers] = result.logs.map(line => line.split(','));
        expect(helper.length).toBeGreaterThan(8);
        for (const member of [...helper, ...scope, ...matchers]) {
            expect(ORPHEUS_DTS, `"${member}" is not declared`).toMatch(new RegExp(`\\b${member}\\??[(:]`));
        }
    });

    it('accept typical test scripts without errors', () => {
        expect(diagnosticsFor(`
            orpheus.test('returns 200', () => orpheus.expect(orpheus.response.status).toBe(200));
            orpheus.test('every breed has a name', () => {
              orpheus.expect(Array.isArray(orpheus.response.data.data)).toBe(true);
              orpheus.response.data.data.forEach((breed, index) => {
                orpheus.expect(breed.attributes).toHaveProperty('name');
              });
            });
            orpheus.test('negated', () => orpheus.expect(orpheus.response.headers['content-type']).not.toContain('xml'));
            orpheus.test('matches', () => orpheus.expect(orpheus.response.statusText).toMatch(/OK/));
            orpheus.environment.set('lastId', orpheus.response.data.id);
            orpheus.log('took', orpheus.response.durationMs);
        `)).toEqual([]);
    });

    it('accept typical pre-request scripts without errors', () => {
        expect(diagnosticsFor(`
            const token = orpheus.environment.get('token') ?? orpheus.resolve('token');
            orpheus.request.headers['Authorization'] = 'Bearer ' + token;
            orpheus.request.url += '?t=' + Date.now();
            if (orpheus.collectionVariables.has('tenant')) orpheus.globals.unset('tenant');
            orpheus.variables.set('started', new Date().toISOString());
            orpheus.request.body = JSON.stringify({ a: 1 });
        `)).toEqual([]);
    });

    it('accept typical invariant rules without errors', () => {
        expect(diagnosticsFor(`
            if (orpheus.step.action === 'Open account') {
              orpheus.model.deposited = (orpheus.model.deposited ?? 0) + Number(orpheus.step.inputs.deposit);
            }
            const accounts = orpheus.probes['List accounts'].data;
            orpheus.invariant('money is conserved', () => {
              const total = accounts.reduce((sum, account) => sum + account.balance, 0);
              orpheus.expect(total).toBe(orpheus.model.deposited);
            });
            orpheus.invariant('no 404 after a step', () => orpheus.expect(orpheus.step.response.status).not.toBe(404));
        `)).toEqual([]);
    });

    it('give completions through a class wrapping the data', () => {
        expect(diagnosticsFor(`
            class Breed {
              constructor(raw) {
                this.id = String(raw.id);
                this.name = String(raw.attributes.name);
              }
            }
            const breeds = orpheus.response.data.data.map(raw => new Breed(raw));
            orpheus.test('names', () => breeds.forEach(b => orpheus.expect(b.name.length).toBeGreaterThan(0)));
        `)).toEqual([]);
        // The inferred class shape is checked too.
        expect(diagnosticsFor(`
            class Breed { constructor(raw) { this.name = String(raw.name); } }
            new Breed({}).nmae;
        `).join('\n')).toMatch(/nmae/);
    });

    it('flag TypeScript-only syntax, which the sandbox would reject', () => {
        expect(diagnosticsFor(`interface Breed { id: string }`).join('\n')).toMatch(/only be used in TypeScript files/);
        expect(diagnosticsFor(`const n: number = 1;`).join('\n')).toMatch(/only be used in TypeScript files/);
    });

    it('still flag real mistakes', () => {
        expect(diagnosticsFor(`orpheus.expect(1).toBeAwesome();`).join('\n')).toMatch(/toBeAwesome/);
        expect(diagnosticsFor(`orpheus.tset('x', () => {});`).join('\n')).toMatch(/tset/);
        // No DOM in the sandbox, so none in the editor.
        expect(diagnosticsFor(`orpheus.log(document.title);`).join('\n')).toMatch(/document/);
        expect(diagnosticsFor(`fetch('https://example.com');`).join('\n')).toMatch(/fetch/);
    });
});
