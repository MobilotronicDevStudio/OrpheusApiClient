/**
 * Infers a JSON Schema from a response body, for contract tests.
 *
 * The schema describes structure only (types, properties, which properties
 * every item has), never values, so it can't carry data out. It reflects one
 * response: a property that happened to be present everywhere becomes
 * required, and the assistant is told to loosen what legitimately varies.
 *
 * Produces the subset `toMatchSchema` checks.
 */

export interface InferredSchema {
    type?: string | string[];
    properties?: Record<string, InferredSchema>;
    required?: string[];
    items?: InferredSchema;
}

/** Array items sampled per array; enough to see variation, bounded in cost. */
const MAX_SAMPLED_ITEMS = 200;
/** Nesting beyond this is left unconstrained. */
const MAX_DEPTH = 20;

function typeOf(value: unknown): string {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    // Numbers are inferred as "number": an id that is whole today may not be.
    return typeof value === 'number' ? 'number' : typeof value;
}

export function inferSchema(value: unknown, depth = 0): InferredSchema {
    if (depth > MAX_DEPTH) return {};
    const type = typeOf(value);
    if (type === 'array') {
        const items = (value as unknown[]).slice(0, MAX_SAMPLED_ITEMS).map(item => inferSchema(item, depth + 1));
        return items.length ? { type, items: mergeSchemas(items) } : { type };
    }
    if (type === 'object') {
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record);
        return {
            type,
            properties: Object.fromEntries(keys.map(key => [key, inferSchema(record[key], depth + 1)])),
            required: keys,
        };
    }
    if (type === 'undefined' || type === 'function' || type === 'symbol' || type === 'bigint') return {};
    return { type };
}

function typesOf(schema: InferredSchema): string[] {
    return schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
}

/**
 * Combines the schemas of several samples, e.g. the items of one array: the
 * types they took, every property any of them had, and as required only the
 * properties all object samples had.
 */
export function mergeSchemas(schemas: InferredSchema[]): InferredSchema {
    if (schemas.some(schema => schema.type === undefined)) return {};
    const types = [...new Set(schemas.flatMap(typesOf))];
    const merged: InferredSchema = { type: types.length === 1 ? types[0] : types };

    const objects = schemas.filter(schema => typesOf(schema).includes('object'));
    if (objects.length) {
        const keys = [...new Set(objects.flatMap(schema => Object.keys(schema.properties ?? {})))];
        merged.properties = Object.fromEntries(keys.map(key => [
            key,
            mergeSchemas(objects.filter(schema => schema.properties?.[key]).map(schema => schema.properties![key])),
        ]));
        merged.required = keys.filter(key => objects.every(schema => schema.required?.includes(key)));
    }

    const arrays = schemas.filter(schema => typesOf(schema).includes('array'));
    const itemSchemas = arrays.flatMap(schema => (schema.items ? [schema.items] : []));
    if (itemSchemas.length) merged.items = mergeSchemas(itemSchemas);

    return merged;
}
