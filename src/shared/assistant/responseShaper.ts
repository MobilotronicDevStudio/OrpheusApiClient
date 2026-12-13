/**
 * Turns raw responses into the bounded, sanitized shape the model sees.
 *
 * Small bodies go inline. Large ones become an inferred structure, a short
 * preview, and a handle the model can pass to `read_body` for the parts it
 * actually needs, so a 5 MB payload costs a few hundred tokens until asked
 * for. Raw bodies are kept in a {@link BodyStore} and sanitized every time
 * they are read, never stored sanitized-once.
 */

import type { ApiResponse } from '../api/apiRequestRunner';
import type { Sanitizer } from './sanitizer';

/** Bodies up to this many characters, once sanitized, are returned whole. */
export const INLINE_BODY_LIMIT = 16 * 1024;

export const READ_BODY_LIMIT = 16 * 1024;

const PREVIEW_ITEMS = 3;

const PREVIEW_STRING = 200;

const SHAPE_DEPTH = 6;

/** Bodies retained per conversation before the oldest are dropped. */
const STORE_CAPACITY = 100;

type BodyKind = 'json' | 'text' | 'binary';

interface StoredBody {
    kind: BodyKind;
    /** Parsed JSON or text. Unsanitized: sanitize on every read. */
    value: unknown;
    contentType?: string;
}

/**
 * Raw response bodies, addressed by opaque handles.
 *
 * Lives as long as a conversation; bounded so a long session cannot grow it
 * without limit.
 */
export class BodyStore {
    //#region private
    private readonly bodies = new Map<string, StoredBody>();
    private next = 1;
    //#endregion

    //#region public
    put(body: StoredBody): string {
        const handle = `body_${this.next++}`;
        this.bodies.set(handle, body);
        if (this.bodies.size > STORE_CAPACITY) {
            const oldest = this.bodies.keys().next().value;
            if (oldest !== undefined) this.bodies.delete(oldest);
        }
        return handle;
    }

    get(handle: string): StoredBody | undefined {
        return this.bodies.get(handle);
    }

    clear(): void {
        this.bodies.clear();
    }
    //#endregion
}

interface BodyDescription {
    kind: BodyKind;
    contentType?: string;
    bytes?: number;
}

/** A binary body: described, never shown. */
export interface BinaryBody extends BodyDescription {
    kind: 'binary';
}

export interface InlineBody extends BodyDescription {
    kind: 'json' | 'text';
    content: unknown;
}

/** A body too large to show whole, kept in the {@link BodyStore} for `read_body`. */
export interface StoredBodyPreview extends BodyDescription {
    kind: 'json' | 'text';
    truncated: true;
    shape?: unknown;
    preview: unknown;
    handle: string;
}

export type ShapedBody = BinaryBody | InlineBody | StoredBodyPreview;

export interface ShapedTest {
    name: string;
    passed: boolean;
    error?: string;
}

export interface ShapedResponse {
    status: number;
    statusText: string;
    /** False when the request failed, or a test assertion did. */
    ok: boolean;
    durationMs?: number;
    timing?: Record<string, number>;
    headers: Record<string, string | string[]>;
    body?: ShapedBody;
    tests?: ShapedTest[];
    scriptLogs?: string[];
    scriptError?: string;
    error?: string;
    redirects?: string[];
}

/** Script log lines, and characters per line, passed to the model. */
const MAX_SCRIPT_LOG_LINES = 50;
const MAX_SCRIPT_LOG_CHARS = 500;

function header(headers: Record<string, string>, name: string): string | undefined {
    const key = Object.keys(headers ?? {}).find(h => h.toLowerCase() === name);
    return key ? headers[key] : undefined;
}

/**
 * Describes a JSON value's structure without its values.
 *
 * Arrays report their length and the union of their first items' shapes, so
 * a list of a thousand records costs the same as a list of one.
 */
export function inferShape(value: unknown, depth = 0): unknown {
    if (value === null) return 'null';
    if (Array.isArray(value)) {
        if (depth >= SHAPE_DEPTH) return `array(${value.length})`;
        const sample = value.slice(0, 20);
        const items = sample.length ? mergeShapes(sample.map(item => inferShape(item, depth + 1))) : 'unknown';
        return { array: value.length, items };
    }
    if (typeof value === 'object') {
        if (depth >= SHAPE_DEPTH) return 'object';
        const result: Record<string, unknown> = {};
        for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
            result[key] = inferShape(child, depth + 1);
        }
        return result;
    }
    return typeof value;
}

/** Merges sibling shapes: object keys are unioned; differing scalars become `a | b`. */
function mergeShapes(shapes: unknown[]): unknown {
    const objects = shapes.filter(s => s && typeof s === 'object' && !('array' in (s as object)));
    if (objects.length === shapes.length && objects.length > 0) {
        const merged: Record<string, unknown> = {};
        for (const shape of objects as Record<string, unknown>[]) {
            for (const [key, child] of Object.entries(shape)) {
                merged[key] = key in merged && JSON.stringify(merged[key]) !== JSON.stringify(child)
                    ? `${describe(merged[key])} | ${describe(child)}`
                    : child;
            }
        }
        return merged;
    }

    const distinct = [...new Set(shapes.map(describe))];
    return distinct.length === 1 ? shapes[0] : distinct.join(' | ');
}

function describe(shape: unknown): string {
    return typeof shape === 'string' ? shape : JSON.stringify(shape);
}

function previewJson(value: unknown, depth = 0): unknown {
    if (typeof value === 'string') {
        return value.length > PREVIEW_STRING ? `${value.slice(0, PREVIEW_STRING)}… (${value.length} chars)` : value;
    }
    if (Array.isArray(value)) {
        const items = value.slice(0, PREVIEW_ITEMS).map(item => previewJson(item, depth + 1));
        if (value.length > PREVIEW_ITEMS) items.push(`… ${value.length - PREVIEW_ITEMS} more`);
        return items;
    }
    if (value && typeof value === 'object') {
        if (depth >= SHAPE_DEPTH) return '{…}';
        const result: Record<string, unknown> = {};
        for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
            result[key] = previewJson(child, depth + 1);
        }
        return result;
    }
    return value;
}

function shapeBody(response: ApiResponse, sanitizer: Sanitizer, store: BodyStore): ShapedBody | undefined {
    const data = response.data;
    if (data === undefined || data === null || data === '') return undefined;

    const contentType = header(response.headers, 'content-type');
    const bytes = response.bodySizeBytes;

    if (response.bodyIsBase64) {
        return { kind: 'binary', contentType, bytes };
    }

    if (typeof data === 'object') {
        const sanitized = sanitizer.sanitizeJson(data);
        if (JSON.stringify(sanitized).length <= INLINE_BODY_LIMIT) {
            return { kind: 'json', contentType, bytes, content: sanitized };
        }
        let preview = previewJson(sanitized);
        if (JSON.stringify(preview).length > INLINE_BODY_LIMIT) {
            preview = `${JSON.stringify(preview).slice(0, INLINE_BODY_LIMIT)}…`;
        }
        return {
            kind: 'json', contentType, bytes, truncated: true,
            shape: inferShape(sanitized), preview,
            handle: store.put({ kind: 'json', value: data, contentType }),
        };
    }

    const text = sanitizer.sanitizeBody(String(data), contentType);
    if (text.length <= INLINE_BODY_LIMIT) {
        return { kind: 'text', contentType, bytes, content: text };
    }
    return {
        kind: 'text', contentType, bytes, truncated: true,
        preview: `${text.slice(0, 2048)}… (${text.length} chars)`,
        handle: store.put({ kind: 'text', value: String(data), contentType }),
    };
}

/**
 * Builds the model-facing view of a response.
 *
 * Every string that leaves here has been through the sanitizer: headers,
 * body, test names and errors, the redirect chain.
 */
export function shapeResponse(response: ApiResponse, sanitizer: Sanitizer, store: BodyStore): ShapedResponse {
    const tests = response.testScriptResult?.tests?.map(test => ({
        name: sanitizer.sanitizeText(test.name),
        passed: test.passed,
        ...(test.error ? { error: sanitizer.sanitizeText(test.error) } : {}),
    }));

    const scriptError = response.preRequestScriptResult?.error ?? response.testScriptResult?.error;
    const timing = response.timingMs
        ? Object.fromEntries(Object.entries(response.timingMs).filter(([, v]) => typeof v === 'number')) as Record<string, number>
        : undefined;

    const shaped: ShapedResponse = {
        status: response.status,
        statusText: sanitizer.sanitizeText(response.statusText ?? ''),
        ok: response.success,
        headers: sanitizer.sanitizeHeaders(response.headers ?? {}),
    };

    if (response.durationMs !== undefined) shaped.durationMs = Math.round(response.durationMs);
    if (timing && Object.keys(timing).length) shaped.timing = timing;
    const body = shapeBody(response, sanitizer, store);
    if (body) shaped.body = body;
    if (tests?.length) shaped.tests = tests;
    const logs = [...(response.preRequestScriptResult?.logs ?? []), ...(response.testScriptResult?.logs ?? [])];
    if (logs.length) {
        shaped.scriptLogs = logs.slice(0, MAX_SCRIPT_LOG_LINES)
            // Sanitized before clipping, so a secret cut in half can't slip through.
            .map(line => sanitizer.sanitizeText(line))
            .map(line => (line.length > MAX_SCRIPT_LOG_CHARS ? `${line.slice(0, MAX_SCRIPT_LOG_CHARS)}…` : line));
        if (logs.length > MAX_SCRIPT_LOG_LINES) shaped.scriptLogs.push(`… ${logs.length - MAX_SCRIPT_LOG_LINES} more lines`);
    }
    if (scriptError) shaped.scriptError = sanitizer.sanitizeText(scriptError);
    if (response.error) shaped.error = sanitizer.sanitizeText(response.error);
    if (response.redirectChain?.length) shaped.redirects = response.redirectChain.map(url => sanitizer.sanitizeUrl(url));

    return shaped;
}

export interface ReadBodyArgs {
    handle: string;
    /** For JSON: `$.items[0].name`-style path. Takes precedence over offset/length. */
    jsonPath?: string;
    offset?: number;
    length?: number;
}

export interface ReadBodyResult {
    content: unknown;
    /** For text slices: where this slice starts, and the total sanitized length. */
    offset?: number;
    totalLength?: number;
    more?: boolean;
}

/**
 * Resolves a simple JSON path: `$`, `.key`, `[n]` and `["key"]` segments.
 *
 * @throws When the path is malformed or does not exist in the value.
 */
export function selectJsonPath(value: unknown, path: string): unknown {
    const trimmed = path.trim();
    if (!trimmed.startsWith('$')) throw new Error('A JSON path must start with "$", e.g. $.items[0].id');

    const segments: (string | number)[] = [];
    const pattern = /\.([A-Za-z_$][\w$-]*)|\[(\d+)\]|\[\s*"([^"]*)"\s*\]|\[\s*'([^']*)'\s*\]/gy;
    pattern.lastIndex = 1;
    while (pattern.lastIndex < trimmed.length) {
        const start = pattern.lastIndex;
        const match = pattern.exec(trimmed);
        if (!match) throw new Error(`Could not parse the JSON path at "${trimmed.slice(start)}".`);
        segments.push(match[2] !== undefined ? Number(match[2]) : (match[1] ?? match[3] ?? match[4]));
    }

    let current: unknown = value;
    for (const segment of segments) {
        if (current === null || typeof current !== 'object' || !(segment in (current as object))) {
            throw new Error(`Nothing exists at ${path}.`);
        }
        current = (current as Record<string | number, unknown>)[segment];
    }
    return current;
}

/**
 * Reads part of a stored body, sanitized.
 *
 * Text is sanitized before it is sliced, so a secret straddling a slice
 * boundary can never leak in halves.
 */
export function readBody(args: ReadBodyArgs, sanitizer: Sanitizer, store: BodyStore): ReadBodyResult {
    const body = store.get(args.handle);
    if (!body) throw new Error(`Unknown body handle "${args.handle}". Handles last for this conversation only.`);

    if (args.jsonPath !== undefined) {
        if (body.kind !== 'json') throw new Error('jsonPath only applies to JSON bodies. Use offset and length.');
        const selected = sanitizer.sanitizeJson(selectJsonPath(body.value, args.jsonPath));
        const text = JSON.stringify(selected);
        if (text.length <= READ_BODY_LIMIT) return { content: selected };
        return {
            content: { truncated: true, shape: inferShape(selected), preview: previewJson(selected) },
            more: true,
        };
    }

    const text = body.kind === 'json'
        ? JSON.stringify(sanitizer.sanitizeJson(body.value), null, 2)
        : sanitizer.sanitizeBody(String(body.value), body.contentType);

    const offset = Math.max(0, Math.floor(args.offset ?? 0));
    const length = Math.min(READ_BODY_LIMIT, Math.max(1, Math.floor(args.length ?? READ_BODY_LIMIT)));
    const content = text.slice(offset, offset + length);

    return { content, offset, totalLength: text.length, more: offset + content.length < text.length };
}
