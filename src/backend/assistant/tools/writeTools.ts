/**
 * Tools that change the app: requests, folders and variables. Writes can
 * decide where a request goes, so they follow the rules in `requestPatch.ts`,
 * pair with the egress guard in the renderer, and every change is shown to
 * the user as a diff they can undo.
 */
import * as z from 'zod/v4';
import { BODY_KINDS, validatePatch, validateVariableChange, type RequestPatch, type VariableScope } from '../../../shared/assistant/requestPatch';
import { SCRIPT_API_REFERENCE } from '../../../shared/scripting/scriptApiReference';
import type { ScriptSyntaxChecker } from '../../../shared/scripting/scriptContext';
import { ToolGroup } from './toolGroup';

export const MAX_SCRIPT_LENGTH = 50_000;

export const MAX_BODY_LENGTH = 200_000;

const keyValueSchema = z.object({
    set: z.record(z.string(), z.string()).optional().describe('Entries to add or replace'),
    remove: z.array(z.string()).optional().describe('Names to remove'),
});

const bodySchema = z.object({
    type: z.enum(BODY_KINDS),
    content: z.string().max(MAX_BODY_LENGTH).optional().describe('For json, text and xml'),
    fields: z.record(z.string(), z.string()).optional().describe('For form-urlencoded and form-data'),
});

const requestFields = {
    method: z.string().optional().describe('GET, POST, PUT, PATCH, DELETE, HEAD or OPTIONS'),
    url: z.string().max(4000).optional().describe('Use {{variables}} as the collection does, e.g. {{baseUrl}}/users'),
    body: bodySchema.optional(),
    bodyVersion: z.string().min(1).max(80).optional().describe('Body version to write; the selected one by default, created if new'),
    auth: z.enum(['inherit', 'none']).optional().describe('Only inherit or none; credentials stay the user\'s'),
    preRequestScript: z.string().max(MAX_SCRIPT_LENGTH).optional().describe('Runs before the request is sent'),
    testScript: z.string().max(MAX_SCRIPT_LENGTH).optional().describe('Runs after the response arrives'),
    scriptVersion: z.string().min(1).max(80).optional().describe('Script version to write; created (unselected) if new'),
};

const writeRules =
    'Rules: headers and query parameters that hold credentials (Authorization, API keys, tokens) ' +
    'must be {{variable}} placeholders, e.g. "Bearer {{token}}"; auth can only be inherit or none; ' +
    'never copy a [REDACTED] value. The user sees every change as a diff and may be asked to accept it.';

const NOT_READ_ONLY = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

/** Checks a patch's rules and its scripts' syntax; throws a message for the model. */
async function checkPatch(patch: RequestPatch, scripts: ScriptSyntaxChecker): Promise<void> {
    const problem = validatePatch(patch);
    if (problem) throw new Error(`${problem} Nothing was changed.`);
    for (const [label, script] of [['pre-request script', patch.preRequestScript], ['test script', patch.testScript]] as const) {
        if (script === undefined) continue;
        const error = await scripts.checkSyntax(script);
        if (error) throw new Error(`The ${label} does not compile: ${error}. Nothing was changed.`);
    }
}

export class WriteTools extends ToolGroup {
    //#region private
    private updateRequest(): void {
        this.server.registerTool('update_request', {
            description:
                "Changes a saved request: name, method, URL, headers, query parameters, body, auth, or scripts. " +
                'Only the fields you pass change. headers and query take {set, remove}. A body replaces the ' +
                'selected body version, or the bodyVersion named (created if new). Scripts are passed in full ' +
                'and replace the current ones (empty string removes); they come in versions, each a ' +
                'pre-request and test script pair, and scriptVersion names one (a new name creates it ' +
                'unselected: check it with run_request and the same scriptVersion). Read the request with ' +
                'get_request first, and check the result with run_request. ' + writeRules + '\n\n' +
                SCRIPT_API_REFERENCE,
            inputSchema: {
                requestId: z.string().describe('Id from list_collections'),
                name: z.string().max(200).optional(),
                headers: keyValueSchema.optional(),
                query: keyValueSchema.optional(),
                ...requestFields,
            },
            annotations: { ...NOT_READ_ONLY, idempotentHint: true },
        }, this.context.guarded<RequestPatch & { requestId: string }>(async ({ requestId, ...patch }) => {
            if (!Object.values(patch).some(value => value !== undefined)) throw new Error('Pass at least one field to change.');
            await checkPatch(patch, this.context.scripts);

            const outcome = await this.context.callUser('proposeChange', {
                ref: this.ids.refFor(requestId),
                patch,
                autoApply: this.context.autoApply(),
                client: this.context.clientName(),
            });
            if (!outcome.applied) {
                throw new Error(outcome.reason ?? 'The user discarded this change. Do not make it again unless they ask you to.');
            }
            return {
                applied: true,
                request: outcome.requestName,
                ...(patch.scriptVersion !== undefined ? { scriptVersion: patch.scriptVersion } : {}),
                next: patch.scriptVersion !== undefined
                    ? `Check it with run_request and scriptVersion "${patch.scriptVersion}".`
                    : 'Check it with run_request.',
            };
        }));
    }

    private createRequest(): void {
        this.server.registerTool('create_request', {
            description:
                'Adds a new request to a collection, at its root or in a folder. Auth defaults to inherit, ' +
                'so it uses the folder or collection auth like its neighbours. Reuse the collection\'s ' +
                '{{variables}} (see list_collections and list_environments) rather than hard-coding hosts. ' +
                writeRules,
            inputSchema: {
                collectionId: z.string().describe('Id from list_collections'),
                folderPath: z.array(z.string()).optional().describe('Folder names from the root; omit for the root'),
                name: z.string().min(1).max(200),
                headers: z.record(z.string(), z.string()).optional(),
                query: z.record(z.string(), z.string()).optional(),
                ...requestFields,
                method: z.string().describe('GET, POST, PUT, PATCH, DELETE, HEAD or OPTIONS'),
                url: z.string().min(1).max(4000).describe('Use {{variables}} as the collection does, e.g. {{baseUrl}}/users'),
            },
            annotations: { ...NOT_READ_ONLY, idempotentHint: false },
        }, this.context.guarded<Omit<RequestPatch, 'headers' | 'query'> & {
            collectionId: string; folderPath?: string[]; name: string; method: string; url: string;
            headers?: Record<string, string>; query?: Record<string, string>;
        }>(async ({ collectionId, folderPath, headers, query, ...rest }) => {
            const request = {
                ...rest,
                ...(headers ? { headers: { set: headers } } : {}),
                ...(query ? { query: { set: query } } : {}),
            };
            await checkPatch(request, this.context.scripts);

            const outcome = await this.context.callUser('proposeCreate', {
                kind: 'request', collectionId, folderPath: folderPath ?? [], request,
                autoApply: this.context.autoApply(), client: this.context.clientName(),
            });
            if (!outcome.applied || !outcome.ref) {
                throw new Error(outcome.reason ?? 'The user discarded this request. Do not create it again unless they ask you to.');
            }
            return { created: true, requestId: this.ids.idFor(outcome.ref), next: 'Run it with run_request.' };
        }));
    }

    private createFolder(): void {
        this.server.registerTool('create_folder', {
            description: 'Adds a folder to a collection, at its root or inside another folder. Its auth inherits from its parent.',
            inputSchema: {
                collectionId: z.string().describe('Id from list_collections'),
                parentPath: z.array(z.string()).optional().describe('Folder names from the root; omit for the root'),
                name: z.string().min(1).max(200),
            },
            annotations: { ...NOT_READ_ONLY, idempotentHint: false },
        }, this.context.guarded<{ collectionId: string; parentPath?: string[]; name: string }>(async ({ collectionId, parentPath, name }) => {
            const problem = validatePatch({ name });
            if (problem) throw new Error(`${problem} Nothing was changed.`);
            const outcome = await this.context.callUser('proposeCreate', {
                kind: 'folder', collectionId, folderPath: parentPath ?? [], name: name.trim(),
                autoApply: this.context.autoApply(), client: this.context.clientName(),
            });
            if (!outcome.applied) {
                throw new Error(outcome.reason ?? 'The user discarded this folder. Do not create it again unless they ask you to.');
            }
            return { created: true, folderPath: [...(parentPath ?? []), name.trim()] };
        }));
    }

    private moveRequest(): void {
        this.server.registerTool('move_request', {
            description:
                'Moves a request to another folder, or to another open collection. Its auth may change, ' +
                'since it inherits from its new folder. Its id stays the same. ' + writeRules,
            inputSchema: {
                requestId: z.string().describe('Id from list_collections'),
                collectionId: z.string().optional().describe('Destination collection; the current one by default'),
                folderPath: z.array(z.string()).describe('Destination folder names from the root; [] for the root'),
            },
            annotations: { ...NOT_READ_ONLY, idempotentHint: true },
        }, this.context.guarded<{ requestId: string; collectionId?: string; folderPath: string[] }>(async ({ requestId, collectionId, folderPath }) => {
            const ref = this.ids.refFor(requestId);
            const outcome = await this.context.callUser('proposeMove', {
                ref, toCollectionId: collectionId ?? ref.collectionId, toFolderPath: folderPath,
                autoApply: this.context.autoApply(), client: this.context.clientName(),
            });
            if (!outcome.applied) throw new Error(outcome.reason ?? 'The user discarded this move. Do not move it again unless they ask you to.');
            if (outcome.ref) this.ids.idFor(outcome.ref);
            return { moved: true, requestId };
        }));
    }

    private deleteRequest(): void {
        this.server.registerTool('delete_request', {
            description:
                'Deletes a saved request. The user is always asked first, whatever the approval mode, and ' +
                'can undo it afterwards. Only delete what the user asked you to.',
            inputSchema: { requestId: z.string().describe('Id from list_collections') },
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        }, this.context.guarded<{ requestId: string }>(async ({ requestId }) => {
            const outcome = await this.context.callUser('proposeDelete', { ref: this.ids.refFor(requestId), client: this.context.clientName() });
            if (!outcome.applied) throw new Error(outcome.reason ?? 'The user kept this request. Do not try to delete it again unless they ask you to.');
            return { deleted: true };
        }));
    }

    private updateVariables(): void {
        this.server.registerTool('update_variables', {
            description:
                'Sets or removes variables in an environment, a collection, or globals. Values are text, ' +
                'and the result names what changed, never values. Variables listed as secretVariables, and ' +
                'names that hold credentials (token, password, api key, ...), are the user\'s alone and are ' +
                'refused. The user sees each change and may be asked to accept it.',
            inputSchema: {
                scope: z.enum(['environment', 'collection', 'globals']),
                environmentId: z.string().optional().describe('For scope "environment"; the active one by default'),
                collectionId: z.string().optional().describe('For scope "collection"'),
                set: z.record(z.string(), z.string().max(10_000)).optional().describe('Variables to add or replace'),
                remove: z.array(z.string()).optional().describe('Variables to remove'),
            },
            annotations: { ...NOT_READ_ONLY, idempotentHint: true },
        }, this.context.guarded<{ scope: VariableScope; environmentId?: string; collectionId?: string; set?: Record<string, string>; remove?: string[] }>(
            async ({ scope, environmentId, collectionId, set, remove }) => {
                const snapshot = await this.context.bridge.call('snapshot', {});
                let secretNames: string[];
                if (scope === 'environment') {
                    const env = environmentId ? snapshot.environments.find(e => e.id === environmentId) : snapshot.environments.find(e => e.active);
                    if (!env) throw new Error(environmentId ? `No environment with id ${environmentId}.` : 'No environment is active; pass environmentId.');
                    environmentId = env.id;
                    secretNames = env.secretNames;
                } else if (scope === 'collection') {
                    const collection = snapshot.collections.find(c => c.id === collectionId);
                    if (!collection) throw new Error('Pass the collectionId of an open collection.');
                    secretNames = collection.secretNames;
                } else {
                    secretNames = snapshot.globals.secretNames;
                }
                const change = { ...(set ? { set } : {}), ...(remove ? { remove } : {}) };
                const problem = validateVariableChange(change, secretNames);
                if (problem) throw new Error(`${problem} Nothing was changed.`);

                const outcome = await this.context.callUser('proposeVariables', {
                    scope, ...(environmentId ? { environmentId } : {}), ...(collectionId ? { collectionId } : {}),
                    change, autoApply: this.context.autoApply(), client: this.context.clientName(),
                });
                if (!outcome.applied) throw new Error(outcome.reason ?? 'The user discarded this change. Do not make it again unless they ask you to.');
                return { applied: true, set: Object.keys(set ?? {}), removed: remove ?? [] };
            },
        ));
    }
    //#endregion

    //#region public
    /** Registers the tools, in the order clients list them. */
    public register(): void {
        this.updateRequest();
        this.createRequest();
        this.createFolder();
        this.moveRequest();
        this.deleteRequest();
        this.updateVariables();
    }
    //#endregion
}
