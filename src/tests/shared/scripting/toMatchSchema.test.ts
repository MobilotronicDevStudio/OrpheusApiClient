/**
 * toMatchSchema, run in the real sandbox, and the inferred schemas it checks.
 */
import { describe, expect, it } from 'vitest';
import { runTestScript } from '@shared/scripting/requestScripts';
import { inProcessScripts } from '@shared/scripting/scriptRunner';
import { VariableScopes } from '@shared/api/variableScopes';
import { inferSchema } from '@shared/assistant/inferSchema';

const BREEDS = {
    data: [
        { id: 'akita', type: 'breed', attributes: { name: 'Akita', life: { min: 10, max: 13 }, hypoallergenic: false, description: 'Loyal' } },
        { id: 'beagle', type: 'breed', attributes: { name: 'Beagle', life: { min: 12, max: 15 }, hypoallergenic: false, description: null } },
    ],
    meta: { total: 2 },
};

/** Runs `orpheus.expect(data).toMatchSchema(schema)` (or .not) in the sandbox. */
async function check(data: unknown, schema: unknown, negated = false) {
    const result = await runTestScript(
        `const schema = ${JSON.stringify(schema)};
         orpheus.test('contract', () => orpheus.expect(orpheus.response.data)${negated ? '.not' : ''}.toMatchSchema(schema));`,
        { url: 'https://x.test', method: 'GET', headers: {} },
        { status: 200, statusText: 'OK', data, headers: {} },
        new VariableScopes(),
        inProcessScripts,
    );
    return { passed: result.tests[0]?.passed ?? false, error: result.tests[0]?.error ?? result.error ?? '' };
}

describe('toMatchSchema', () => {
    const schema = {
        type: 'object',
        required: ['data'],
        properties: {
            data: {
                type: 'array',
                minItems: 1,
                items: {
                    type: 'object',
                    required: ['id', 'attributes'],
                    properties: {
                        id: { type: 'string', pattern: '^[a-z]+$' },
                        type: { const: 'breed' },
                        attributes: {
                            type: 'object',
                            required: ['name'],
                            properties: {
                                name: { type: 'string', minLength: 1 },
                                life: { type: 'object', properties: { min: { type: 'integer', minimum: 0 }, max: { type: 'number', maximum: 40 } } },
                                description: { type: ['string', 'null'] },
                            },
                        },
                    },
                },
            },
        },
    };

    it('passes a response that keeps the contract', async () => {
        expect(await check(BREEDS, schema)).toEqual({ passed: true, error: '' });
    });

    it('reports a changed type with its path', async () => {
        const broken = structuredClone(BREEDS);
        (broken.data[1].attributes as Record<string, unknown>).name = null;
        const { passed, error } = await check(broken, schema);
        expect(passed).toBe(false);
        expect(error).toContain('$.data[1].attributes.name: expected string, got null');
    });

    it('reports a missing required property', async () => {
        const broken = structuredClone(BREEDS);
        delete (broken.data[0] as Record<string, unknown>).id;
        expect((await check(broken, schema)).error).toContain('$.data[0].id: missing');
    });

    it('checks additionalProperties, enum, anyOf, ranges and patterns', async () => {
        const cases: [unknown, unknown, string][] = [
            [{ a: 1, b: 2 }, { type: 'object', properties: { a: {} }, additionalProperties: false }, '$.b: unexpected property'],
            ['red', { enum: ['green', 'blue'] }, '$: expected one of ["green","blue"], got "red"'],
            [true, { anyOf: [{ type: 'string' }, { type: 'number' }] }, '$: matches none of the allowed shapes'],
            [[1], { type: 'array', minItems: 2 }, '$: expected at least 2 items, got 1'],
            [5, { type: 'integer', maximum: 3 }, '$: expected at most 3, got 5'],
            [1.5, { type: 'integer' }, '$: expected integer, got number'],
            ['ABC', { type: 'string', pattern: '^[a-z]+$' }, 'does not match /^[a-z]+$/'],
            [{ 'content-type': 1 }, { properties: { 'content-type': { type: 'string' } } }, '$["content-type"]: expected string, got number'],
        ];
        for (const [value, rule, message] of cases) {
            expect((await check(value, rule)).error, JSON.stringify(rule)).toContain(message);
        }
    });

    it('lists the first problems and says when there are more', async () => {
        const items = Array.from({ length: 8 }, () => ({ name: 1 }));
        const { error } = await check(items, { type: 'array', items: { properties: { name: { type: 'string' } } } });
        expect(error.match(/expected string, got number/g)).toHaveLength(5);
        expect(error).toContain('(and more)');
    });

    it('negates with .not', async () => {
        expect((await check(BREEDS, schema, true)).passed).toBe(false);
        expect((await check({ data: 'nope' }, schema, true)).passed).toBe(true);
    });
});

describe('inferSchema', () => {
    it('describes structure, never values', () => {
        const schema = inferSchema(BREEDS);
        expect(JSON.stringify(schema)).not.toMatch(/Akita|Loyal|akita/);
        expect(schema).toMatchObject({
            type: 'object',
            required: ['data', 'meta'],
            properties: { meta: { type: 'object', properties: { total: { type: 'number' } } } },
        });
    });

    it('merges array items: every property seen, required only if all have it, types combined', () => {
        const schema = inferSchema([{ id: 1, tag: 'a' }, { id: 2, note: null }, { id: 3, tag: null }]);
        expect(schema).toEqual({
            type: 'array',
            items: {
                type: 'object',
                properties: { id: { type: 'number' }, tag: { type: ['string', 'null'] }, note: { type: 'null' } },
                required: ['id'],
            },
        });
    });

    it('handles empty arrays and mixed item types', () => {
        expect(inferSchema([])).toEqual({ type: 'array' });
        expect(inferSchema([1, 'a', null])).toEqual({ type: 'array', items: { type: ['number', 'string', 'null'] } });
    });

    it('produces a schema the response it came from passes', async () => {
        expect(await check(BREEDS, inferSchema(BREEDS))).toEqual({ passed: true, error: '' });
        // ...and catches the same response with a field changed.
        const broken = structuredClone(BREEDS);
        (broken.meta as Record<string, unknown>).total = 'two';
        expect((await check(broken, inferSchema(BREEDS))).error).toContain('$.meta.total: expected number, got string');
    });
});
