/**
 * Converts between Orpheus ApiCollection and Postman Collection v2/v2.1/v3 format.
 * Also handles Postman Environment import (JSON/YAML).
 * Supports both JSON and YAML representations.
 */

import { dump as yamlDump } from 'js-yaml';
import { ApiCollection, ApiCollectionFolder } from '../models/api/apiCollection';
import { ApiRequest } from '../models/api/apiRequest';
import { ApiHttpVerb } from '../models/api/apiHttpVerb';
import { ApiBodyType } from '../models/api/apiBodyType';
import { ApiRequestCommon, type BodyVersion } from '../models/api/apiRequestCommon';
import { Dictionary } from '../common/dictionary';
import { ApiEnvironment } from '../models/api/apiEnvironment';
import { ImportedBody } from './importedBody';
import {
    NoneAuthConfig,
    BasicAuthConfig,
    BearerAuthConfig,
    ApiKeyAuthConfig,
} from '../authentication/authConfig';
import { ValueOrVariable } from '../common/valueOrVariable';
import { ConverterCommon } from './converterCommon';
import { ApiAuthType } from '../models/api/apiAuthType';

interface PostmanHeader { key: string; value: string; disabled?: boolean }
interface PostmanQueryParam { key: string; value: string; disabled?: boolean }

interface PostmanUrlObject {
    raw?: string;
    host?: string[];
    path?: string[];
    query?: PostmanQueryParam[];
    protocol?: string;
    port?: string;
}

interface PostmanFormField { key: string; value?: string; disabled?: boolean; type?: string; src?: string }

interface PostmanBody {
    mode?: string;
    raw?: string;
    urlencoded?: PostmanFormField[];
    formdata?: PostmanFormField[];
}

interface PostmanAuthKV { key: string; value: string }

interface PostmanAuth {
    type: string;
    basic?: PostmanAuthKV[];
    bearer?: PostmanAuthKV[];
    apikey?: PostmanAuthKV[];
}

interface PostmanRequest {
    method?: string;
    header?: PostmanHeader[];
    url?: string | PostmanUrlObject;
    body?: PostmanBody;
    auth?: PostmanAuth;
    description?: string;
}

interface PostmanItem {
    name?: string;
    request?: PostmanRequest;
    item?: PostmanItem[];
    description?: string;
}

interface PostmanEnvValue {
    key: string;
    value: string;
    enabled?: boolean;
    type?: string;
}

interface PostmanCollection {
    info?: { name?: string; description?: string; schema?: string };
    item?: PostmanItem[];
}

/** Reads Postman collections and environments. */
export class PostmanImporter {
    //#region private
    private static urlRaw(url: string | PostmanUrlObject | undefined): string {
        if (!url) return '';
        if (typeof url === 'string') return url;
        return url.raw ?? '';
    }

    private static urlQuery(url: string | PostmanUrlObject | undefined): Dictionary<string, string> {
        const dict = new Dictionary<string, string>();
        if (!url || typeof url === 'string') return dict;
        for (const q of url.query ?? []) {
            if (!q.disabled && q.key) dict.set(q.key, q.value ?? '');
        }
        return dict;
    }

    private static headers(headers: PostmanHeader[] | undefined): Dictionary<string, string> {
        const dict = new Dictionary<string, string>();
        for (const h of headers ?? []) {
            if (!h.disabled && h.key) dict.set(h.key, h.value ?? '');
        }
        return dict;
    }

    private static authValue(pairs: PostmanAuthKV[] | undefined, key: string): string {
        return pairs?.find(p => p.key === key)?.value ?? '';
    }

    private static request(item: PostmanItem): ApiRequest {
        const req = new ApiRequest();
        req.Name = item.name ?? 'Untitled';
        req.Description = item.request?.description ?? '';
        req.Verb = ConverterCommon.parseVerb(item.request?.method);
        req.URL = PostmanImporter.urlRaw(item.request?.url);
        req.Headers = PostmanImporter.headers(item.request?.header);
        req.QueryParams = PostmanImporter.urlQuery(item.request?.url);

        const auth = item.request?.auth;
        if (auth) {
            switch (auth.type) {
                case 'basic':
                    req.Auth = new BasicAuthConfig(
                        ValueOrVariable.fromValue(PostmanImporter.authValue(auth.basic, 'username')),
                        ValueOrVariable.fromValue(PostmanImporter.authValue(auth.basic, 'password')),
                    );
                    break;
                case 'bearer':
                    req.Auth = new BearerAuthConfig(
                        ValueOrVariable.fromValue(PostmanImporter.authValue(auth.bearer, 'token')),
                    );
                    break;
                case 'apikey':
                    req.Auth = new ApiKeyAuthConfig(
                        ValueOrVariable.fromValue(PostmanImporter.authValue(auth.apikey, 'value')),
                        ValueOrVariable.fromValue(PostmanImporter.authValue(auth.apikey, 'key') || 'X-API-Key'),
                    );
                    break;
                default:
                    req.Auth = new NoneAuthConfig();
            }
        } else {
            req.Auth = new NoneAuthConfig();
        }

        // Body: stored in the same versioned structure the app uses
        const body = item.request?.body;
        if (body?.mode === 'raw' && body.raw) {
            req.Body = ImportedBody.create(body.raw);
            req.SelectedBodyVersion = ImportedBody.VERSION_NAME;
        } else if (body?.mode === 'urlencoded' && body.urlencoded) {
            req.Body = PostmanImporter.formBody(body.urlencoded, ApiBodyType.FORM_URLENCODED);
            req.SelectedBodyVersion = ImportedBody.VERSION_NAME;
        } else if (body?.mode === 'formdata' && body.formdata) {
            req.Body = PostmanImporter.formBody(body.formdata, ApiBodyType.FORM_DATA);
            req.SelectedBodyVersion = ImportedBody.VERSION_NAME;
        }

        return req;
    }

    /**
     * Builds a form body version from Postman fields.
     *
     * Disabled fields and file fields are left out: a form body here holds text
     * fields only.
     */
    private static formBody(fields: PostmanFormField[], type: ApiBodyType): Dictionary<string, any> {
        const content = new Dictionary<string, any>();
        for (const field of fields) {
            if (field.disabled || field.type === 'file' || !field.key) continue;
            content.set(field.key, field.value ?? '');
        }
        const version = new Dictionary<string, any>();
        version.set('type', type);
        version.set('content', content);
        const body = new Dictionary<string, any>();
        body.set(ImportedBody.VERSION_NAME, version);
        return body;
    }

    private static items(
        items: PostmanItem[],
    ): { requests: ApiRequest[]; folders: ApiCollectionFolder[] } {
        const requests: ApiRequest[] = [];
        const folders: ApiCollectionFolder[] = [];

        for (const item of items) {
            if (item.item && Array.isArray(item.item)) {
                const folder = new ApiCollectionFolder(item.name ?? 'Folder');
                const sub = PostmanImporter.items(item.item);
                folder.Requests = sub.requests;
                folder.Folders = sub.folders;
                folders.push(folder);
            } else if (item.request) {
                requests.push(PostmanImporter.request(item));
            }
        }

        return { requests, folders };
    }
    //#endregion

    //#region public
    /**
     * Import a Postman Collection v2, v2.1, or v3 JSON/YAML text and return an ApiCollection.
     * Accepts raw text in either JSON or YAML format.
     * Throws if the input is not a recognisable Postman collection.
     *
     * @throws {Error} Thrown when the input is not a supported Postman collection.
     */
    public static importCollectionText(text: string): ApiCollection {
        const json = ConverterCommon.parseDocument(text);
        return PostmanImporter.importCollection(json);
    }

    /**
     * Import a Postman Collection v2, v2.1, or v3 object and return an ApiCollection.
     * Throws if the input is not a recognisable Postman collection.
     *
     * @throws {Error} Thrown when the input is not a supported Postman collection.
     */
    public static importCollection(json: any): ApiCollection {
        const schema: string = json?.info?.schema ?? '';
        const isPostman =
            /^https?:\/\/schema\.getpostman\.com\//.test(schema) ||
            json?.info?._postman_id !== undefined ||
            Array.isArray(json?.item);

        if (!isPostman) {
            throw new Error('Not a valid Postman collection');
        }

        const collection = new ApiCollection(
            json.info?.name ?? 'Imported Collection',
            json.info?.description ?? '',
        );

        const { requests, folders } = PostmanImporter.items(json.item ?? []);
        collection.Requests = requests;
        collection.Folders = folders;

        return collection;
    }

    /**
     * Import a Postman Environment from raw JSON/YAML text and return an ApiEnvironment.
     * Supports Postman environment export formats (v2/v2.1/v3).
     * Throws if the input is not a recognisable Postman environment.
     *
     * @throws {Error} Thrown when the input is not a supported Postman environment.
     */
    public static importEnvironmentText(text: string): ApiEnvironment {
        const doc = ConverterCommon.parseDocument(text);
        return PostmanImporter.importEnvironment(doc);
    }

    /**
     * Import a Postman Environment from a parsed object and return an ApiEnvironment.
     * Throws if the input is not a recognisable Postman environment.
     *
     * @throws {Error} Thrown when the input is not a supported Postman environment.
     */
    public static importEnvironment(doc: any): ApiEnvironment {
        // Postman environments have a `values` array and typically
        // `_postman_variable_scope` === 'environment' or at minimum `name` + `values`.
        const isPostmanEnv =
            doc?._postman_variable_scope === 'environment' ||
            (typeof doc?.name === 'string' && Array.isArray(doc?.values));

        if (!isPostmanEnv) {
            throw new Error('Not a valid Postman environment');
        }

        const envId = doc.id ?? doc._postman_id ?? `env-${crypto.randomUUID()}`;
        const envName = doc.name ?? 'Imported Environment';

        const environment = new ApiEnvironment(String(envId), envName);

        const values: PostmanEnvValue[] = doc.values ?? [];
        for (const entry of values) {
            if (entry.key && entry.enabled !== false) {
                environment.Variables.set(entry.key, entry.value ?? '');
                // Postman's own "secret" variable type carries the same intent.
                if (entry.type === 'secret') environment.Secrets.push(entry.key);
            }
        }

        return environment;
    }
    //#endregion
}

/** Writes a collection as a Postman v2.1 collection. */
export class PostmanExporter {
    //#region private
    private static verb(verb: ApiHttpVerb): string {
        return verb.toUpperCase();
    }

    private static headers(dict: Dictionary<string, string>): PostmanHeader[] {
        return dict.entries().map(([key, value]) => ({ key, value }));
    }

    private static query(dict: Dictionary<string, string>): PostmanQueryParam[] {
        return dict.entries().map(([key, value]) => ({ key, value }));
    }

    private static request(req: ApiRequest): PostmanItem {
        const urlRaw = req.URL;
        const queryParams = PostmanExporter.query(req.QueryParams);

        const urlObj: PostmanUrlObject = { raw: urlRaw };
        if (queryParams.length > 0) urlObj.query = queryParams;

        const postmanReq: PostmanRequest = {
            method: PostmanExporter.verb(req.Verb),
            header: PostmanExporter.headers(req.Headers),
            url: urlObj,
            description: req.Description,
        };

        const auth = req.Auth;
        if (auth.type === ApiAuthType.BASIC) {
            const a = auth as BasicAuthConfig;
            postmanReq.auth = {
                type: 'basic',
                basic: [
                    { key: 'username', value: a.username.value ?? '' },
                    { key: 'password', value: a.password.value ?? '' },
                ],
            };
        } else if (auth.type === ApiAuthType.BEARER) {
            const a = auth as BearerAuthConfig;
            postmanReq.auth = {
                type: 'bearer',
                bearer: [{ key: 'token', value: a.token.value ?? '' }],
            };
        } else if (auth.type === ApiAuthType.APIKEY) {
            const a = auth as ApiKeyAuthConfig;
            postmanReq.auth = {
                type: 'apikey',
                apikey: [
                    { key: 'key', value: a.headerName.value ?? 'X-API-Key' },
                    { key: 'value', value: a.key.value ?? '' },
                ],
            };
        }

        // Body: the version the request actually sends, not just the first.
        const body = ApiRequestCommon.selectedBody(req);
        if (body) {
            const postmanBody = PostmanExporter.body(body);
            if (postmanBody) postmanReq.body = postmanBody;
        }

        return { name: req.Name, request: postmanReq };
    }

    private static body(body: BodyVersion): PostmanBody | undefined {
        if (body.type === ApiBodyType.FORM_URLENCODED) {
            return {
                mode: 'urlencoded',
                urlencoded: ApiRequestCommon.readFormEntries(body.content).map(([key, value]) => ({ key, value })),
            };
        }
        if (body.type === ApiBodyType.FORM_DATA) {
            return {
                mode: 'formdata',
                formdata: ApiRequestCommon.readFormEntries(body.content).map(([key, value]) => ({ key, value, type: 'text' })),
            };
        }
        if (body.content === undefined) return undefined;
        return { mode: 'raw', raw: String(body.content) };
    }

    private static folder(folder: ApiCollectionFolder): PostmanItem {
        return {
            name: folder.Name,
            item: [
                ...folder.Requests.map(request => PostmanExporter.request(request)),
                ...folder.Folders.map(child => PostmanExporter.folder(child)),
            ],
        };
    }

    private static collection(collection: ApiCollection): PostmanCollection {
        return {
            info: {
                name: collection.Name,
                description: collection.Description,
                schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
            },
            item: [
                ...collection.Requests.map(request => PostmanExporter.request(request)),
                ...collection.Folders.map(folder => PostmanExporter.folder(folder)),
            ],
        };
    }
    //#endregion

    //#region public
    public static toJson(collection: ApiCollection): string {
        return JSON.stringify(PostmanExporter.collection(collection), null, 2);
    }

    public static toYaml(collection: ApiCollection): string {
        return yamlDump(PostmanExporter.collection(collection), { noRefs: true, lineWidth: -1 });
    }
    //#endregion
}
