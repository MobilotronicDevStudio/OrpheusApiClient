/**
 * Output meant to be read by a coding agent, or any program: JSON, bounded,
 * and with secrets hidden.
 *
 * It reuses what the in-app assistant shows its model: the same sanitizer,
 * fed the same secrets (secret and sensitively named variables, auth
 * credentials, cookies), and the same response shaping. A body too large to
 * show is described by its structure and a preview; with a bodies folder it
 * is also written there whole, sanitized, for the agent to open.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ApiResponse } from '../shared/api/apiRequestRunner';
import { CookieJar } from '../shared/api/cookieJar';
import { BodyStore, shapeResponse, type ShapedBody, type ShapedResponse } from '../shared/assistant/responseShaper';
import { Sanitizer, type SecretValue } from '../shared/assistant/sanitizer';
import { collectAppSecrets } from '../shared/assistant/secretCollector';
import type { ApiCollection } from '../shared/models/api/apiCollection';
import type { ApiEnvironment } from '../shared/models/api/apiEnvironment';
import type { ApiGlobals } from '../shared/models/api/apiGlobals';
import type { CollectionRunResult } from '../shared/types/collectionRunTypes';
import { CliError } from './cliFiles';

export interface SecretSources {
    collection: ApiCollection;
    environment: ApiEnvironment | undefined;
    globals: ApiGlobals;
    cookieJar?: CookieJar;
}

/** Description of a body that was not shown, and where it was written, if it was. */
export interface BodyReference {
    kind: string;
    contentType?: string;
    bytes?: number;
    savedTo?: string;
}

export class AgentOutput {
    //#region private
    private static extensionOf(kind: string): string {
        return kind === 'json' ? 'json' : 'txt';
    }

    private static fileName(index: number | undefined, name: string, kind: string): string {
        const slug = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'response';
        return `${index === undefined ? '' : `${String(index).padStart(3, '0')}-`}${slug}.${AgentOutput.extensionOf(kind)}`;
    }

    private readonly sanitizer: Sanitizer;
    private readonly bodiesDir: string | undefined;
    private readonly store = new BodyStore();

    /** The whole body behind a shaped one, sanitized: a stored body is kept raw. */
    private fullBody(body: ShapedBody): string | undefined {
        if (body.kind === 'binary') return undefined;
        const value = 'handle' in body ? this.store.get(body.handle)?.value : (body as { content?: unknown }).content;
        if (value === undefined) return undefined;
        if (body.kind === 'json') return `${JSON.stringify(this.sanitizer.sanitizeJson(value), null, 2)}\n`;
        return this.sanitizer.sanitizeBody(String(value), body.contentType);
    }

    private save(body: ShapedBody, index: number | undefined, name: string): string | undefined {
        if (!this.bodiesDir) return undefined;
        const content = this.fullBody(body);
        if (content === undefined) return undefined;
        const file = path.join(this.bodiesDir, AgentOutput.fileName(index, name, body.kind));
        try {
            fs.mkdirSync(this.bodiesDir, { recursive: true });
            fs.writeFileSync(file, content, 'utf8');
        } catch (error) {
            throw new CliError(`Can't write ${file}: ${(error as Error).message}`);
        }
        return file;
    }

    private reference(body: ShapedBody, savedTo: string | undefined): BodyReference {
        return {
            kind: body.kind,
            ...(body.contentType ? { contentType: body.contentType } : {}),
            ...(body.bytes !== undefined ? { bytes: body.bytes } : {}),
            ...(savedTo ? { savedTo } : {}),
        };
    }
    //#endregion

    //#region constructor
    constructor(sanitizer: Sanitizer, bodiesDir?: string) {
        this.sanitizer = sanitizer;
        this.bodiesDir = bodiesDir;
    }
    //#endregion

    //#region public
    public static readonly BODIES_HELP = `      --save-bodies <folder>      Write response bodies there in full, secrets hidden`;

    /** Every secret the command's files and options hold, for the sanitizer. */
    public static sanitizerFor(sources: SecretSources, earlier: SecretValue[] = []): Sanitizer {
        return new Sanitizer([...earlier, ...AgentOutput.secretsOf(sources)]);
    }

    /**
     * The secret values the sources hold now. Values given with --env-var are
     * in the environment by now, so they follow its rule: hidden when it marks
     * them secret or their name says credential, as in the app.
     */
    public static secretsOf(sources: SecretSources): SecretValue[] {
        return collectAppSecrets({
            collections: () => [sources.collection],
            environments: () => (sources.environment ? [sources.environment] : []),
            activeEnvironmentId: () => sources.environment?.Id ?? null,
            globals: () => sources.globals,
            cookieJar: () => sources.cookieJar ?? new CookieJar(),
        });
    }

    /** Marks the variables a script made secret, so they are hidden like the ones marked in the files. */
    public static markScriptSecrets(
        secrets: Partial<Record<string, string[]>> | undefined,
        sources: Pick<SecretSources, 'collection' | 'environment' | 'globals'>,
    ): void {
        const add = (list: string[], names: string[] | undefined) => {
            for (const name of names ?? []) if (!list.includes(name)) list.push(name);
        };
        if (sources.environment) add(sources.environment.Secrets, secrets?.environment);
        add(sources.collection.Secrets, secrets?.collection);
        add(sources.globals.Secrets, secrets?.globals);
    }

    /**
     * One response, as the assistant's run_request returns it. A body too
     * large to show keeps its structure and preview, and is written to the
     * bodies folder when there is one.
     */
    public response(response: ApiResponse, name: string): Omit<ShapedResponse, 'body'> & { body?: unknown } {
        const shaped = shapeResponse(response, this.sanitizer, this.store);
        const body = shaped.body;
        if (body && 'handle' in body) {
            const { handle: _handle, ...preview } = body;
            const savedTo = this.save(body, undefined, name);
            return {
                ...shaped,
                body: savedTo
                    ? { ...preview, savedTo }
                    : { ...preview, note: 'Too large to show whole. Pass --save-bodies <folder> to write it to a file.' },
            };
        }
        return shaped;
    }

    /**
     * A collection or plan run: a summary and one row per request. Bodies
     * stay out of the rows; with a bodies folder each is written there and
     * its row says where.
     */
    public run(run: CollectionRunResult) {
        let row = 0;
        return {
            summary: {
                collection: run.collectionName,
                total: run.totalRequests, passed: run.passed, failed: run.failed, skipped: run.skipped,
                iterations: run.iterations ?? 1, durationMs: Math.round(run.totalDurationMs),
                ...(run.folderPath?.length ? { folder: run.folderPath.join('/') } : {}),
                ...(run.planName !== undefined ? { plan: run.planName, planId: run.planId } : {}),
            },
            ...(this.bodiesDir ? {} : { note: 'Response bodies are left out. Pass --save-bodies <folder> to write them to files.' }),
            results: run.results.filter(Boolean).map(result => {
                row += 1;
                const name = [...result.folderPath, result.requestName].join('/');
                const location = {
                    request: name,
                    iteration: result.iteration,
                    ...(result.stepIndex !== undefined ? { step: result.stepIndex + 1 } : {}),
                    ...(result.repeat && result.repeat > 1 ? { repeat: result.repeat } : {}),
                };
                if (result.skipped) return { ...location, skipped: true, reason: result.skipReason };
                const shaped = shapeResponse(result.response, this.sanitizer, this.store);
                const error = shaped.error ?? shaped.scriptError;
                return {
                    ...location,
                    status: shaped.status,
                    ok: shaped.ok,
                    durationMs: Math.round(result.durationMs),
                    ...(shaped.tests ? { tests: shaped.tests } : {}),
                    ...(error ? { error } : {}),
                    ...(shaped.body ? { body: this.reference(shaped.body, this.save(shaped.body, row, name)) } : {}),
                };
            }),
        };
    }

    /**
     * The JSON to print, with a last pass over its text for every known
     * secret, as the assistant's tools make. A text pass, not a structural
     * one: that would also hide fields such as `secretVariables`, which list
     * names, not values.
     */
    public json(value: unknown): string {
        const text = this.sanitizer.sanitizeText(JSON.stringify(value));
        try {
            return `${JSON.stringify(JSON.parse(text), null, 2)}\n`;
        } catch {
            return `${text}\n`;
        }
    }

    /** Text to print, cleaned of every known secret. */
    public text(value: string): string {
        return this.sanitizer.sanitizeText(value);
    }
    //#endregion
}
