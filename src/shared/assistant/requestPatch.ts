/**
 * Changes the assistant may make to a request, and the rules they follow.
 *
 * Edits are patches: they name only the fields they change, so values the
 * model saw masked never travel back and overwrite real ones. The rules
 * exist because the model never knows a secret:
 *
 * - No value may contain a redaction marker.
 * - A header or query parameter with a sensitive name (Authorization,
 *   X-Api-Key, token, ...) must be a `{{variable}}` placeholder, optionally
 *   after an auth scheme. A literal there is either invented or someone's
 *   data on its way out.
 * - Auth can only be set to inherit or none; credentials stay the user's.
 *
 * Pure, so it runs the same in the MCP server (validation) and the renderer
 * (applying), and can be tested directly.
 */
import { ApiRequest } from '../models/api/apiRequest';
import type { ApiRequestScript } from '../models/api/apiRequestScript';
import { ApiHttpVerb } from '../models/api/apiHttpVerb';
import { ApiBodyType } from '../models/api/apiBodyType';
import { InheritAuthConfig, NoneAuthConfig } from '../authentication/authConfig';
import { ApiAuthType } from '../models/api/apiAuthType';
import { Dictionary } from '../common/dictionary';
import { ApiRequestCommon } from '../models/api/apiRequestCommon';
import { REDACTED, isCredentialName } from './sanitizer';

export const BODY_KINDS = ['none', 'json', 'text', 'xml', 'form-urlencoded', 'form-data'] as const;
export type BodyKind = (typeof BODY_KINDS)[number];

const BODY_TYPE_OF: Record<BodyKind, ApiBodyType> = {
    none: ApiBodyType.NONE,
    json: ApiBodyType.JSON,
    text: ApiBodyType.RAW,
    xml: ApiBodyType.XML,
    'form-urlencoded': ApiBodyType.FORM_URLENCODED,
    'form-data': ApiBodyType.FORM_DATA,
};

export interface BodyPatch {
    type: BodyKind;
    content?: string;
    fields?: Record<string, string>;
}

export interface KeyValuePatch {
    set?: Record<string, string>;
    remove?: string[];
}

export interface RequestPatch {
    name?: string;
    method?: string;
    url?: string;
    headers?: KeyValuePatch;
    query?: KeyValuePatch;
    body?: BodyPatch;
    /** Body version to write; the selected one by default, created when new. */
    bodyVersion?: string;
    auth?: 'inherit' | 'none';
    preRequestScript?: string;
    testScript?: string;
    /** Script version to write; the selected one by default, created (unselected) when new. */
    scriptVersion?: string;
}

/** The redaction marker without its closing bracket, so it also matches `[REDACTED:name]`. */
const REDACTION_MARKER = REDACTED.slice(0, -1);

/** Whether text carries a value the sanitizer withheld, which must never be written back. */
export function hasRedaction(text: string): boolean {
    return text.includes(REDACTION_MARKER);
}

/** A sensitive value may only be a placeholder, optionally after an auth scheme. */
const PLACEHOLDER_ONLY = /^\s*(?:(?:Bearer|Basic|Token|Digest|ApiKey)\s+)?\{\{\s*[^{}\s]+\s*\}\}\s*$/i;

const DEFAULT_BODY_VERSION = 'Default';
const DEFAULT_SCRIPT_VERSION = 'Default';

function stringsOf(patch: RequestPatch): [string, string][] {
    const out: [string, string][] = [];
    const add = (label: string, value: unknown) => { if (typeof value === 'string') out.push([label, value]); };
    add('name', patch.name);
    add('url', patch.url);
    for (const [kind, kv] of [['header', patch.headers], ['query parameter', patch.query]] as const) {
        for (const [key, value] of Object.entries(kv?.set ?? {})) { add(`${kind} name`, key); add(`${kind} ${key}`, value); }
        for (const key of kv?.remove ?? []) add(`${kind} name`, key);
    }
    add('body', patch.body?.content);
    for (const [key, value] of Object.entries(patch.body?.fields ?? {})) { add('body field name', key); add(`body field ${key}`, value); }
    add('body version', patch.bodyVersion);
    add('pre-request script', patch.preRequestScript);
    add('test script', patch.testScript);
    add('script version', patch.scriptVersion);
    return out;
}

/** True when a URL, with placeholders standing in for text, is http(s) or starts with a placeholder. */
function plausibleUrl(url: string): boolean {
    if (/^\s*\{\{/.test(url)) return true;
    try {
        const parsed = new URL(url.replace(/\{\{\s*([^}\s]+)\s*\}\}/g, 'x'));
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

/** Checks a patch against the rules. Returns null when it may be applied, otherwise a message for the model. */
export function validatePatch(patch: RequestPatch): string | null {
    for (const [label, value] of stringsOf(patch)) {
        if (value.includes(REDACTION_MARKER)) {
            return `The ${label} contains a redaction marker. Refer to secrets with a {{variable}} placeholder instead.`;
        }
    }
    if (patch.name !== undefined && !patch.name.trim()) return 'The name cannot be empty.';
    if (patch.method !== undefined && !Object.values(ApiHttpVerb).includes(patch.method.toUpperCase() as ApiHttpVerb)) {
        return `Unknown method "${patch.method}". Use one of ${Object.values(ApiHttpVerb).join(', ')}.`;
    }
    if (patch.url !== undefined && !plausibleUrl(patch.url)) {
        return 'The URL must be an http(s) URL, or start with a {{variable}} such as {{baseUrl}}.';
    }
    for (const [kind, kv] of [['header', patch.headers], ['query parameter', patch.query]] as const) {
        for (const [key, value] of Object.entries(kv?.set ?? {})) {
            if (!key.trim()) return `A ${kind} name cannot be empty.`;
            if (isCredentialName(key) && !PLACEHOLDER_ONLY.test(value)) {
                return `The ${kind} "${key}" holds a credential, so its value must be a {{variable}} placeholder ` +
                    `(optionally after a scheme, e.g. "Bearer {{token}}"), never a literal.`;
            }
        }
    }
    for (const [key, value] of Object.entries(patch.body?.fields ?? {})) {
        if (isCredentialName(key) && !PLACEHOLDER_ONLY.test(value)) {
            return `The body field "${key}" holds a credential, so its value must be a {{variable}} placeholder.`;
        }
    }
    if (patch.body && !BODY_KINDS.includes(patch.body.type)) return `Unknown body type "${patch.body.type}".`;
    return null;
}

export type VariableScope = 'environment' | 'collection' | 'globals';

export interface VariableChange {
    set?: Record<string, string>;
    remove?: string[];
}

/**
 * Checks a variable change against the rules: variables the user marked
 * secret, and names that hold credentials, are the user's alone; no value
 * may contain a redaction marker. Returns null when it may be applied,
 * otherwise a message for the model.
 */
export function validateVariableChange(change: VariableChange, secretNames: readonly string[]): string | null {
    const names = [...Object.keys(change.set ?? {}), ...(change.remove ?? [])];
    if (!names.length) return 'Pass variables to set or remove.';
    for (const name of names) {
        if (!name.trim() || /[{}]/.test(name)) return `"${name}" is not a valid variable name; use the bare name, without braces.`;
        if (secretNames.includes(name)) return `"${name}" is marked secret, so only the user can change it.`;
        if (isCredentialName(name)) return `"${name}" looks like a credential, so only the user can change it.`;
    }
    for (const [name, value] of Object.entries(change.set ?? {})) {
        if (value.includes(REDACTION_MARKER)) return `The value of "${name}" contains a redaction marker.`;
    }
    return null;
}

/** Applies set/remove to a dictionary, matching names case-insensitively for headers. */
function applyKeyValues(target: Dictionary<string, string>, patch: KeyValuePatch | undefined, caseInsensitive: boolean): void {
    if (!patch) return;
    const find = (name: string) => target.keys().find(key => (caseInsensitive ? key.toLowerCase() === name.toLowerCase() : key === name));
    for (const name of patch.remove ?? []) {
        const key = find(name);
        if (key !== undefined) target.remove(key);
    }
    for (const [name, value] of Object.entries(patch.set ?? {})) {
        const key = find(name);
        if (key !== undefined && key !== name) target.remove(key);
        target.set(name, value);
    }
}

/** The body as named versions, converting the old flat format if needed. */
function bodyVersions(request: ApiRequest): Dictionary<string, any> {
    const body = request.Body;
    if (body && ApiRequestCommon.isLegacyFlatBody(body)) {
        const legacy = new Dictionary<string, any>();
        const entry = new Dictionary<string, any>();
        entry.set('type', body.get('type'));
        entry.set('content', body.get('content'));
        legacy.set(DEFAULT_BODY_VERSION, entry);
        request.Body = legacy;
        request.SelectedBodyVersion = DEFAULT_BODY_VERSION;
    }
    request.Body ??= new Dictionary<string, any>();
    return request.Body;
}

/** Applies a validated patch to a request, in place. */
export function applyPatch(request: ApiRequest, patch: RequestPatch): void {
    if (patch.name !== undefined) request.Name = patch.name.trim();
    if (patch.method !== undefined) request.Verb = patch.method.toUpperCase() as ApiHttpVerb;
    if (patch.url !== undefined) request.URL = patch.url.trim();
    applyKeyValues(request.Headers, patch.headers, true);
    applyKeyValues(request.QueryParams, patch.query, false);

    if (patch.body) {
        const versions = bodyVersions(request);
        const hadVersions = versions.size > 0;
        const name = patch.bodyVersion ?? ApiRequestCommon.selectedBodyVersionName(request) ?? DEFAULT_BODY_VERSION;
        const entry = new Dictionary<string, any>();
        const type = BODY_TYPE_OF[patch.body.type];
        entry.set('type', type);
        if (type === ApiBodyType.FORM_URLENCODED || type === ApiBodyType.FORM_DATA) {
            const fields = new Dictionary<string, string>();
            for (const [key, value] of Object.entries(patch.body.fields ?? {})) fields.set(key, value);
            entry.set('content', fields);
        } else if (type !== ApiBodyType.NONE) {
            entry.set('content', patch.body.content ?? '');
        }
        versions.set(name, entry);
        // A first body is selected so it gets sent; another new version waits for the user.
        if (!hadVersions) request.SelectedBodyVersion = name;
    }

    if (patch.auth === 'inherit') request.Auth = new InheritAuthConfig();
    if (patch.auth === 'none') request.Auth = new NoneAuthConfig();

    if (patch.preRequestScript !== undefined || patch.testScript !== undefined) {
        const name = patch.scriptVersion ?? (request.SelectedScriptVersion || DEFAULT_SCRIPT_VERSION);
        request.Script ??= new Dictionary<string, ApiRequestScript>();
        let target = request.Script.get(name);
        if (!target) {
            target = { name, preRequestScript: '', postRequestScript: '' };
            request.Script.set(name, target);
        }
        if (!request.SelectedScriptVersion) request.SelectedScriptVersion = name;
        if (patch.preRequestScript !== undefined) target.preRequestScript = patch.preRequestScript;
        if (patch.testScript !== undefined) target.postRequestScript = patch.testScript;
    }
}

/**
 * The request's definition as text, for a line diff: method and URL,
 * headers, query, auth, and the selected body. Scripts are diffed apart.
 */
export function describeRequestText(request: ApiRequest): string {
    const lines = [`${request.Verb} ${request.URL}`];
    request.Headers.forEach((key, value) => lines.push(`Header ${key}: ${value}`));
    request.QueryParams.forEach((key, value) => lines.push(`Query ${key}=${value}`));
    const authType = String((request.Auth as { type?: unknown })?.type ?? ApiAuthType.NONE);
    lines.push(`Auth: ${authType === ApiAuthType.INHERIT ? 'inherit' : authType}`);

    const body = request.Body;
    if (body && body.size) {
        const legacy = ApiRequestCommon.isLegacyFlatBody(body);
        const names = legacy ? [DEFAULT_BODY_VERSION] : body.keys();
        for (const name of names) {
            const version = legacy ? { type: body.get('type'), content: body.get('content') } : ApiRequestCommon.readBodyVersion(body.get(name));
            const selected = legacy || name === request.SelectedBodyVersion || (!body.has(request.SelectedBodyVersion) && name === names[0]);
            lines.push(`Body ${name}${selected ? ' (selected)' : ''}: ${version.type}`);
            if (version.type === ApiBodyType.FORM_URLENCODED || version.type === ApiBodyType.FORM_DATA) {
                for (const [key, value] of ApiRequestCommon.readFormEntries(version.content)) lines.push(`  ${key}=${value}`);
            } else if (version.content !== undefined && version.content !== null && String(version.content)) {
                for (const line of String(version.content).split(/\r?\n/)) lines.push(`  ${line}`);
            }
        }
    }
    return lines.join('\n');
}
