/**
 * Converts OpenAPI 3.x / Swagger 2.0 (JSON or YAML) to an Orpheus ApiCollection.
 * Only import is supported (there is no meaningful export to OpenAPI from a collection).
 */

import { ConverterCommon } from './converterCommon';
import { ApiCollection, ApiCollectionFolder } from '../models/api/apiCollection';
import { ApiRequest } from '../models/api/apiRequest';
import { ApiHttpVerb } from '../models/api/apiHttpVerb';
import { Dictionary } from '../common/dictionary';
import { ImportedBody } from './importedBody';
import { NoneAuthConfig } from '../authentication/authConfig';

const OPENAPI_METHODS: ApiHttpVerb[] = [
    ApiHttpVerb.GET,
    ApiHttpVerb.POST,
    ApiHttpVerb.PUT,
    ApiHttpVerb.DELETE,
    ApiHttpVerb.PATCH,
    ApiHttpVerb.HEAD,
    ApiHttpVerb.OPTIONS,
];

export class OpenApiImporter {
    //#region private
    private static baseUrl(doc: any): string {
        // OpenAPI 3.x
        if (Array.isArray(doc.servers) && doc.servers.length > 0) {
            const url: string = doc.servers[0].url ?? '';
            return url.replace(/\/$/, '');
        }
        // Swagger 2.x
        if (doc.host) {
            const scheme = doc.schemes?.[0] ?? 'https';
            const basePath: string = doc.basePath ?? '';
            return `${scheme}://${doc.host}${basePath}`.replace(/\/$/, '');
        }
        return '';
    }

    private static operationName(op: any, method: string, path: string): string {
        if (op.operationId) return op.operationId;
        if (op.summary) return op.summary;
        return `${method.toUpperCase()} ${path}`;
    }

    private static parameters(
        parameters: any[],
    ): { headers: Dictionary<string, string>; query: Dictionary<string, string> } {
        const headers = new Dictionary<string, string>();
        const query = new Dictionary<string, string>();

        for (const param of parameters ?? []) {
            const name: string = param.name ?? '';
            const example: string =
                param.example !== undefined
                    ? String(param.example)
                    : param.schema?.example !== undefined
                        ? String(param.schema.example)
                        : '';

            if (param.in === 'header') {
                headers.set(name, example);
            } else if (param.in === 'query') {
                query.set(name, example);
            }
            // path and cookie parameters are intentionally ignored
        }

        return { headers, query };
    }

    /**
     * Convert a single OpenAPI operation to an ApiRequest.
     * `path` is the raw path string, e.g. `/users/{id}`.
     * `baseUrl` is the server base, e.g. `https://api.example.com`.
     */
    private static request(op: any, method: ApiHttpVerb, path: string, baseUrl: string): ApiRequest {
        const req = new ApiRequest();
        req.Name = OpenApiImporter.operationName(op, method, path);
        req.Description = op.description ?? op.summary ?? '';
        req.Verb = method;
        req.URL = `${baseUrl}${path}`;
        req.Auth = new NoneAuthConfig();

        const allParams: any[] = op.parameters ?? [];
        const { headers, query } = OpenApiImporter.parameters(allParams);
        req.Headers = headers;
        req.QueryParams = query;

        const requestBody = op.requestBody ?? op.body; // body is Swagger 2.x style
        if (requestBody) {
            let example = '';
            // OpenAPI 3.x: requestBody.content
            const content = requestBody.content;
            if (content) {
                const firstMime = Object.keys(content)[0];
                const schema = content[firstMime]?.schema;
                if (schema?.example !== undefined) example = JSON.stringify(schema.example, null, 2);
                else if (content[firstMime]?.example !== undefined)
                    example = JSON.stringify(content[firstMime].example, null, 2);
            }

            req.Body = ImportedBody.create(example);
            req.SelectedBodyVersion = ImportedBody.VERSION_NAME;
        }

        return req;
    }
    //#endregion

    //#region public
    /**
     * Import an OpenAPI 3.x or Swagger 2.0 document (JSON or YAML string) and return an ApiCollection.
     * Each tag becomes a folder; untagged operations go to the root.
     * Throws if the document is not a recognisable OpenAPI/Swagger spec.
     *
     * @throws {Error} Thrown when the input is not a supported OpenAPI or Swagger document.
     */
    public static importCollection(text: string): ApiCollection {
        const doc = ConverterCommon.parseDocument(text);

        const isOpenApi3 = typeof doc?.openapi === 'string' && doc.openapi.startsWith('3');
        const isSwagger2 = typeof doc?.swagger === 'string' && doc.swagger.startsWith('2');

        if (!isOpenApi3 && !isSwagger2) {
            throw new Error('Not a valid OpenAPI 3.x or Swagger 2.0 document');
        }

        const title: string = doc.info?.title ?? 'Imported API';
        const description: string = doc.info?.description ?? '';
        const baseUrl = OpenApiImporter.baseUrl(doc);

        const collection = new ApiCollection(title, description);

        const tagFolders = new Map<string, ApiCollectionFolder>();

        const paths: Record<string, any> = doc.paths ?? {};
        for (const [path, pathItem] of Object.entries(paths)) {
            for (const method of OPENAPI_METHODS) {
                const op = (pathItem as any)?.[method.toLowerCase()];
                if (!op) continue;

                const req = OpenApiImporter.request(op, method, path, baseUrl);

                const tags: string[] = op.tags ?? [];
                if (tags.length > 0) {
                    const tag = tags[0];
                    if (!tagFolders.has(tag)) {
                        const folder = new ApiCollectionFolder(tag);
                        tagFolders.set(tag, folder);
                        collection.Folders.push(folder);
                    }
                    tagFolders.get(tag)!.Requests.push(req);
                } else {
                    collection.Requests.push(req);
                }
            }
        }

        return collection;
    }
    //#endregion
}
