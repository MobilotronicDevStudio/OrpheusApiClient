/**
 * JavaScript evaluated inside the QuickJS sandbox before each user script.
 *
 * It builds the `orpheus` helper from a handful of host functions that only
 * pass strings across the boundary, so nothing from the host realm (no
 * object, prototype or function) is ever reachable from a script. Values
 * cross as JSON.
 *
 * The matchers behind `orpheus.expect()` live here too, because the value
 * under test lives in the sandbox: functions, regular expressions and
 * `undefined` would not survive a trip through JSON. That includes
 * `toMatchSchema`, which checks a value against a JSON Schema subset: type
 * (one or several), properties, required, additionalProperties, items,
 * enum, const, anyOf, min/max length, items and value, and pattern.
 *
 * The expression evaluates to a function taking the host bridge and the
 * request, response and exploration state as JSON, and returning the helper
 * plus a `finish()` that reports the request, test results and the
 * exploration's model back as JSON.
 */
export const SANDBOX_PRELUDE = String.raw`(function (host, requestJson, responseJson, explorationJson) {
    'use strict';

    const decode = text => (text === undefined ? undefined : JSON.parse(text));
    const encode = value => (value === undefined ? undefined : JSON.stringify(value));

    function describe(value) {
        if (typeof value === 'string') return JSON.stringify(value);
        if (value === undefined) return 'undefined';
        try {
            const text = JSON.stringify(value);
            return text === undefined ? String(value) : text;
        } catch (error) {
            return String(value);
        }
    }

    function deepEquals(a, b) {
        if (Object.is(a, b)) return true;
        if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
        if (Array.isArray(a) || Array.isArray(b)) {
            if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
            return a.every((item, i) => deepEquals(item, b[i]));
        }
        const aKeys = Object.keys(a);
        const bKeys = Object.keys(b);
        if (aKeys.length !== bKeys.length) return false;
        return aKeys.every(key => Object.prototype.hasOwnProperty.call(b, key) && deepEquals(a[key], b[key]));
    }

    const MAX_SCHEMA_ISSUES = 20;

    function typeOf(value) {
        if (value === null) return 'null';
        if (Array.isArray(value)) return 'array';
        if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
        return typeof value;
    }

    function childPath(path, key) {
        return typeof key === 'number' ? path + '[' + key + ']'
            : /^[A-Za-z_$][\w$]*$/.test(key) ? path + '.' + key
            : path + '[' + JSON.stringify(key) + ']';
    }

    /** Collects every way the value breaks the schema, each with its JSON path. */
    function schemaIssues(value, schema, path, issues) {
        if (issues.length >= MAX_SCHEMA_ISSUES || schema === true || schema === undefined || schema === null) return;
        if (schema === false) { issues.push(path + ': no value is allowed here'); return; }
        const actualType = typeOf(value);

        if (schema.anyOf) {
            const matches = schema.anyOf.some(option => { const sub = []; schemaIssues(value, option, path, sub); return !sub.length; });
            if (!matches) issues.push(path + ': matches none of the allowed shapes');
        }
        if (schema.type !== undefined) {
            const types = Array.isArray(schema.type) ? schema.type : [schema.type];
            const fits = types.some(t => t === actualType || (t === 'number' && actualType === 'integer'));
            if (!fits) {
                issues.push(path + ': expected ' + types.join(' or ') + ', got ' + (actualType === 'integer' ? 'number' : actualType));
                return;
            }
        }
        if ('const' in schema && !deepEquals(value, schema.const)) issues.push(path + ': expected ' + describe(schema.const) + ', got ' + describe(value));
        if (Array.isArray(schema.enum) && !schema.enum.some(option => deepEquals(option, value))) {
            issues.push(path + ': expected one of ' + describe(schema.enum) + ', got ' + describe(value));
        }

        if (actualType === 'object') {
            const properties = schema.properties || {};
            for (const key of schema.required || []) {
                if (!Object.prototype.hasOwnProperty.call(value, key)) issues.push(childPath(path, key) + ': missing');
            }
            for (const key of Object.keys(properties)) {
                if (Object.prototype.hasOwnProperty.call(value, key)) schemaIssues(value[key], properties[key], childPath(path, key), issues);
            }
            if (schema.additionalProperties !== undefined && schema.additionalProperties !== true) {
                for (const key of Object.keys(value)) {
                    if (Object.prototype.hasOwnProperty.call(properties, key)) continue;
                    if (schema.additionalProperties === false) issues.push(childPath(path, key) + ': unexpected property');
                    else schemaIssues(value[key], schema.additionalProperties, childPath(path, key), issues);
                }
            }
        } else if (actualType === 'array') {
            if (typeof schema.minItems === 'number' && value.length < schema.minItems) issues.push(path + ': expected at least ' + schema.minItems + ' items, got ' + value.length);
            if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) issues.push(path + ': expected at most ' + schema.maxItems + ' items, got ' + value.length);
            if (schema.items) value.forEach((item, i) => schemaIssues(item, schema.items, childPath(path, i), issues));
        } else if (actualType === 'string') {
            if (typeof schema.minLength === 'number' && value.length < schema.minLength) issues.push(path + ': expected at least ' + schema.minLength + ' characters');
            if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) issues.push(path + ': expected at most ' + schema.maxLength + ' characters');
            if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) issues.push(path + ': ' + describe(value) + ' does not match /' + schema.pattern + '/');
        } else if (actualType === 'number' || actualType === 'integer') {
            if (typeof schema.minimum === 'number' && value < schema.minimum) issues.push(path + ': expected at least ' + schema.minimum + ', got ' + value);
            if (typeof schema.maximum === 'number' && value > schema.maximum) issues.push(path + ': expected at most ' + schema.maximum + ', got ' + value);
        }
    }

    function expect(actual) {
        const build = negated => {
            const assert = (passed, message) => {
                if (passed === negated) throw new Error(negated ? 'Expected NOT: ' + message : 'Expected: ' + message);
            };
            return {
                toBe(expected) { assert(Object.is(actual, expected), describe(actual) + ' to be ' + describe(expected)); },
                toEqual(expected) { assert(deepEquals(actual, expected), describe(actual) + ' to equal ' + describe(expected)); },
                toBeTruthy() { assert(!!actual, describe(actual) + ' to be truthy'); },
                toBeFalsy() { assert(!actual, describe(actual) + ' to be falsy'); },
                toBeNullish() { assert(actual === null || actual === undefined, describe(actual) + ' to be null or undefined'); },
                toContain(expected) {
                    const contains = typeof actual === 'string'
                        ? actual.includes(String(expected))
                        : Array.isArray(actual) && actual.some(item => deepEquals(item, expected));
                    assert(contains, describe(actual) + ' to contain ' + describe(expected));
                },
                toBeGreaterThan(expected) { assert(typeof actual === 'number' && actual > expected, describe(actual) + ' to be greater than ' + expected); },
                toBeLessThan(expected) { assert(typeof actual === 'number' && actual < expected, describe(actual) + ' to be less than ' + expected); },
                toHaveProperty(name) {
                    const has = typeof actual === 'object' && actual !== null && Object.prototype.hasOwnProperty.call(actual, name);
                    assert(has, describe(actual) + ' to have property ' + describe(name));
                },
                toMatch(pattern) {
                    const regex = pattern instanceof RegExp ? pattern : new RegExp(pattern);
                    assert(typeof actual === 'string' && regex.test(actual), describe(actual) + ' to match ' + pattern);
                },
                toMatchSchema(schema) {
                    const issues = [];
                    schemaIssues(actual, schema, '$', issues);
                    const shown = issues.slice(0, 5).join('; ');
                    const more = issues.length > 5 ? ' (and more)' : '';
                    assert(!issues.length, negated ? 'value to match the schema' : 'value to match the schema, but ' + shown + more);
                },
            };
        };
        return Object.assign(build(false), { not: build(true) });
    }

    const scope = name => Object.freeze({
        get: variable => decode(host.get(name, String(variable))),
        set: (variable, value, options) => {
            host.set(name, String(variable), encode(value), options && options.secret ? 'secret' : undefined);
        },
        unset: variable => { host.unset(name, String(variable)); },
        has: variable => host.get(name, String(variable)) !== undefined,
    });

    const request = JSON.parse(requestJson);
    const response = responseJson === undefined ? undefined : JSON.parse(responseJson);
    const exploration = explorationJson === undefined ? undefined : JSON.parse(explorationJson);
    const tests = [];

    function test(name, fn) {
        try {
            fn();
            tests.push({ name: String(name), passed: true });
        } catch (error) {
            tests.push({ name: String(name), passed: false, error: error instanceof Error ? error.message : String(error) });
        }
    }

    const explorationApi = exploration === undefined ? {} : {
        step: Object.freeze(exploration.step),
        probes: Object.freeze(exploration.probes),
        model: exploration.model && typeof exploration.model === 'object' ? exploration.model : {},
        invariant: test,
    };

    const orpheus = Object.freeze({
        request,
        response,
        variables: scope('request'),
        planVariables: scope('plan'),
        environment: scope('environment'),
        collectionVariables: scope('collection'),
        globals: scope('globals'),
        resolve: variable => decode(host.resolve(String(variable))),
        log: (...args) => {
            host.log(args.map(arg => {
                if (typeof arg === 'string') return arg;
                const text = JSON.stringify(arg);
                return text === undefined ? String(arg) : text;
            }).join(' '));
        },
        test,
        expect,
        ...explorationApi,
    });

    return { orpheus, finish: () => JSON.stringify({ request, tests, model: explorationApi.model }) };
})`;
