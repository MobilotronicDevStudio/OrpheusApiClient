/**
 * Tools that read what the app holds: collections, environments, requests,
 * responses and their bodies. None of them changes anything.
 */
import * as z from 'zod/v4';
import { readBody, shapeResponse } from '../../../shared/assistant/responseShaper';
import { inferSchema } from '../../../shared/assistant/inferSchema';
import { ApiRequest } from '../../../shared/models/api/apiRequest';
import { ModelViews } from './modelViews';
import { ToolGroup } from './toolGroup';

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

export class ReadTools extends ToolGroup {
    //#region private
    private listCollections(): void {
        this.server.registerTool('list_collections', {
            description:
                'Lists every open collection with its folders and requests. Each request has an id ' +
                'used by the other tools, its method, and its URL as written ({{variables}} unresolved).',
            inputSchema: {},
            annotations: READ_ONLY,
        }, this.context.guarded<Record<string, never>>(async (_args, { sanitizer }) => {
            const snapshot = await this.bridge.call('snapshot', {});
            return { collections: snapshot.collections.map(c => this.views.collection(c, sanitizer)) };
        }));
    }

    private listEnvironments(): void {
        this.server.registerTool('list_environments', {
            description:
                'Lists environments (id, name, whether it is active, variable names, whether invariant suites may ' +
                'explore it) and the global variable names. Values are never returned. secretVariables are the user\'s alone.',
            inputSchema: {},
            annotations: READ_ONLY,
        }, this.context.guarded<Record<string, never>>(async () => {
            const snapshot = await this.bridge.call('snapshot', {});
            return {
                environments: snapshot.environments.map(e => ({
                    id: e.id, name: e.name, active: e.active, variables: e.variableNames,
                    ...(e.secretNames.length ? { secretVariables: e.secretNames } : {}),
                    ...(e.allowExploration ? { allowExploration: true } : {}),
                })),
                globals: {
                    variables: snapshot.globals.variableNames,
                    ...(snapshot.globals.secretNames.length ? { secretVariables: snapshot.globals.secretNames } : {}),
                },
            };
        }));
    }

    private getRequest(): void {
        this.server.registerTool('get_request', {
            description:
                'Shows how a saved request is defined: method, URL, headers, query parameters, body ' +
                'versions and the selected body, its scripts, and how it authenticates. Scripts come in ' +
                'versions, each a pre-request and test script pair; the selected one runs, and ' +
                'scriptVersion reads another. Sensitive values are redacted.',
            inputSchema: {
                requestId: z.string().describe('Id from list_collections'),
                scriptVersion: z.string().optional().describe('Script version to show; the selected one by default'),
            },
            annotations: READ_ONLY,
        }, this.context.guarded<{ requestId: string; scriptVersion?: string }>(async ({ requestId, scriptVersion }, { sanitizer }) => {
            const detail = await this.bridge.call('getRequest', { ref: this.ids.refFor(requestId) });
            if (!detail) throw new Error('That request no longer exists. Call list_collections again.');
            const request = ApiRequest.fromObject(detail.request);
            if (scriptVersion !== undefined) {
                if (!request.Script?.has(scriptVersion)) {
                    throw new Error(`There is no script version named "${scriptVersion}". Versions: ${request.Script?.keys().join(', ') ?? ''}.`);
                }
                request.SelectedScriptVersion = scriptVersion;
            }
            return ModelViews.request(request, sanitizer, detail.request);
        }));
    }

    private getLastResponse(): void {
        this.server.registerTool('get_last_response', {
            description:
                'Returns the response from the most recent send of a request in this session — ' +
                'whether the user sent it or a tool did. Null when it has not been sent.',
            inputSchema: { requestId: z.string().describe('Id from list_collections') },
            annotations: READ_ONLY,
        }, this.context.guarded<{ requestId: string }>(async ({ requestId }, { sanitizer }) => {
            const response = await this.bridge.call('getLastResponse', { ref: this.ids.refFor(requestId) });
            return { response: response ? shapeResponse(response, sanitizer, this.bodies) : null };
        }));
    }

    private getResponseSchema(): void {
        this.server.registerTool('get_response_schema', {
            description:
                'Infers a JSON Schema from the last response of a request: types, properties, and which ' +
                'properties every item had. Values are never included. Use it to write a contract test, ' +
                "e.g. orpheus.test('matches the contract', () => orpheus.expect(orpheus.response.data).toMatchSchema(schema)). " +
                'It reflects one response, so loosen what legitimately varies: drop "required" for optional ' +
                'fields, allow "null" where a field can be empty. Send the request first if it has no response.',
            inputSchema: { requestId: z.string().describe('Id from list_collections') },
            annotations: READ_ONLY,
        }, this.context.guarded<{ requestId: string }>(async ({ requestId }) => {
            const response = await this.bridge.call('getLastResponse', { ref: this.ids.refFor(requestId) });
            if (!response) throw new Error('This request has no response yet. Send it with run_request first.');
            if (response.bodyIsBase64 || typeof response.data === 'string' || response.data === undefined) {
                throw new Error('The last response body is not JSON, so it has no schema to infer.');
            }
            return { status: response.status, schema: inferSchema(response.data) };
        }));
    }

    private readBody(): void {
        this.server.registerTool('read_body', {
            description:
                'Reads part of a large response body by the handle a response returned. For JSON, ' +
                'pass jsonPath ($.items[0].id style). Otherwise page through text with offset/length.',
            inputSchema: {
                handle: z.string().describe('body.handle from a response'),
                jsonPath: z.string().optional().describe('e.g. $.data[3].attributes'),
                offset: z.number().int().min(0).optional(),
                length: z.number().int().min(1).optional(),
            },
            annotations: READ_ONLY,
        }, this.context.guarded<{ handle: string; jsonPath?: string; offset?: number; length?: number }>(
            async (args, { sanitizer }) => readBody(args, sanitizer, this.bodies),
        ));
    }
    //#endregion

    //#region public
    /** Registers the tools, in the order clients list them. */
    public register(): void {
        this.listCollections();
        this.listEnvironments();
        this.getRequest();
        this.getLastResponse();
        this.getResponseSchema();
        this.readBody();
    }
    //#endregion
}
