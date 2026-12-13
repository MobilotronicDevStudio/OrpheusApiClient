/**
 * The script API, condensed for a model writing pre-request or test scripts.
 *
 * Kept in step with `sandboxPrelude.ts` (what exists at run time) and
 * `scriptCompletions.ts` (what the editor suggests).
 */
export const SCRIPT_API_REFERENCE = `Script API (plain JavaScript, strict mode; no network, timers, require or DOM; stopped after 10 s):
- orpheus.request: { url, method, headers, body } as it will be sent. A pre-request script may change any of them.
- orpheus.response (test scripts only): { status, statusText, data, headers, durationMs }. data is parsed JSON when the body is JSON, otherwise text. Header names are lowercase.
- orpheus.test(name, fn): one named check. A failed expectation fails that test only; the rest still run.
- orpheus.expect(value): toBe, toEqual (deep), toBeTruthy, toBeFalsy, toBeNullish, toContain (string or array), toBeGreaterThan, toBeLessThan, toHaveProperty(name), toMatch(regex or string), toMatchSchema(jsonSchema). Prefix .not to negate: orpheus.expect(x).not.toBe(0).
- Contract tests: get_response_schema infers a JSON Schema from a real response; put it in the script as a constant and check it with orpheus.expect(orpheus.response.data).toMatchSchema(schema). toMatchSchema supports type, properties, required, additionalProperties, items, enum, const, anyOf, min/maxItems, min/maxLength, minimum/maximum and pattern.
- Variables: orpheus.variables (this run), orpheus.planVariables (the execution plan being run; never saved), orpheus.environment, orpheus.collectionVariables, orpheus.globals, each with get(name), set(name, value, { secret?: boolean }), unset(name), has(name). A variable set in a pre-request script is used by this request's {{placeholders}}. Mark tokens and other credentials { secret: true }. orpheus.resolve(name) reads whichever scope wins.
- orpheus.log(...values): shown to the user in the response viewer.
- Invariant suite rules only: a rule's code runs after every step and the rule breaks when an expect fails or the code throws; orpheus.step is { index, action, inputs, response: { status, data } } for the step just taken; orpheus.probes[requestName] is { status, data } for each request the rule reads, sent after it; orpheus.model is the rule's own object, kept for the run. Rules never send requests.
Example test script:
orpheus.test('returns 200', () => orpheus.expect(orpheus.response.status).toBe(200));
orpheus.test('lists breeds', () => {
  orpheus.expect(Array.isArray(orpheus.response.data.data)).toBe(true);
  orpheus.expect(orpheus.response.data.data.length).toBeGreaterThan(0);
});`;
