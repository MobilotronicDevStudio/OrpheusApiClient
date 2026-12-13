/**
 * Autocomplete definitions for the `orpheus` helper object
 * available inside pre-request and test scripts.
 *
 * Each entry maps a dot-path prefix to its available child members.
 * The CodeEditor uses these to show a completion popup as the user types.
 */

export interface CompletionItem {
    label: string
    insertText: string
    detail?: string
    documentation?: string
}

/**
 * Completion entries keyed by the expression prefix that should trigger them.
 *
 * Each key represents the exact member path before the cursor, such as
 * `orpheus.` or `orpheus.request.`.
 */
export type CompletionMap = Record<string, CompletionItem[]>

const orpheusMembers: CompletionItem[] = [
    {
        label: 'request',
        insertText: 'request',
        detail: 'ScriptRequest',
        documentation: 'The current request object. Available in both pre-request and test scripts. Mutable in pre-request scripts — changes to url, method, headers, and body are applied before the HTTP request is sent.',
    },
    {
        label: 'response',
        insertText: 'response',
        detail: 'ScriptResponse | undefined',
        documentation: 'The response object. Only populated in test scripts — undefined in pre-request scripts. Contains the HTTP status, parsed body, headers, and duration.',
    },
    {
        label: 'variables',
        insertText: 'variables',
        detail: '{ get(name): unknown; set(name, value): void }',
        documentation: 'Request-scoped variables for the current execution. Changes persist across pre-request and test scripts within the same request run. Use get() to read and set() to write.',
    },
    {
        label: 'planVariables',
        insertText: 'planVariables',
        detail: 'ScriptVariableScope',
        documentation: 'Variables of the execution plan being run. Sit above the active environment and below the request. Writes are seen by later requests in the same run and are never saved.\n\nExample: orpheus.planVariables.set("orderId", orpheus.response.data.id);',
    },
    {
        label: 'environment',
        insertText: 'environment',
        detail: 'ScriptVariableScope',
        documentation: 'Variables of the active environment. Writes take effect immediately for later requests in the same run and are saved to the environment file afterwards.\n\nExample: orpheus.environment.set("token", orpheus.response.data.access_token);',
    },
    {
        label: 'collectionVariables',
        insertText: 'collectionVariables',
        detail: 'ScriptVariableScope',
        documentation: 'Variables of the collection that owns this request. Sit below the active environment but above globals, and are saved with the collection.\n\nExample: orpheus.collectionVariables.set("userId", "42");',
    },
    {
        label: 'globals',
        insertText: 'globals',
        detail: 'ScriptVariableScope',
        documentation: 'Application-wide variables, available to every collection and environment. Lowest priority in resolution.\n\nExample: orpheus.globals.set("sessionId", "123");',
    },
    {
        label: 'resolve',
        insertText: 'resolve()',
        detail: '(name: string) => unknown',
        documentation: 'Read a variable the way the request runner does — checking request, then plan, then environment, then collection, then globals — without caring which scope defines it.',
    },
    {
        label: 'log',
        insertText: 'log()',
        detail: '(...args: unknown[]) => void',
        documentation: 'Capture log output that is displayed in the Scripts output panel after the request runs. Accepts any number of arguments — objects are JSON-serialised.',
    },
    {
        label: 'test',
        insertText: 'test()',
        detail: '(name: string, fn: () => void) => void',
        documentation: 'Declare a named assertion block. The block runs immediately; a failed assertion inside it marks that test as failed without stopping the rest of the script. A request with any failing test is reported as failed, including in collection runs.',
    },
    {
        label: 'expect',
        insertText: 'expect()',
        detail: '(actual: unknown) => OrpheusExpectation',
        documentation: 'Start an assertion chain: orpheus.expect(orpheus.response.status).toBe(200). Matchers: toBe, toEqual, toBeTruthy, toBeFalsy, toBeNullish, toContain, toBeGreaterThan, toBeLessThan, toHaveProperty, toMatch, toMatchSchema. Prefix with .not to invert.',
    },
    {
        label: 'invariant',
        insertText: 'invariant()',
        detail: '(name: string, fn: () => void) => void',
        documentation: "In an invariant suite's rules: a named rule that must hold after every step. A failed expectation breaks the rule, and the explorer shrinks the sequence that broke it.",
    },
    {
        label: 'step',
        insertText: 'step',
        detail: 'ExplorationStep | undefined',
        documentation: "In an invariant suite's rules: the step just taken, with index, action (the request's name), inputs (the values it got) and response { status, data }.",
    },
    {
        label: 'probes',
        insertText: 'probes',
        detail: 'Record<string, { status, data }> | undefined',
        documentation: "In an invariant suite's rules: the probes' responses after the step, by request name.",
    },
    {
        label: 'model',
        insertText: 'model',
        detail: 'Record<string, any> | undefined',
        documentation: "In an invariant suite's rules: an object the rules write to, to keep track of what should be true. It lasts for the sequence.",
    },
]

const stepMembers: CompletionItem[] = [
    { label: 'index', insertText: 'index', detail: 'number', documentation: '1 for the first action after setup.' },
    { label: 'action', insertText: 'action', detail: 'string', documentation: "The request's name." },
    { label: 'inputs', insertText: 'inputs', detail: 'Record<string, any>', documentation: "The values the step's inputs got, by variable name." },
    { label: 'response', insertText: 'response', detail: '{ status: number; data: any }', documentation: "The step's response: status 0 when none came back." },
]

const requestMembers: CompletionItem[] = [
    {
        label: 'url',
        insertText: 'url',
        detail: 'string',
        documentation: 'The fully resolved request URL, including any substituted variables. Modifying this in a pre-request script changes the URL that will be used for the HTTP request.',
    },
    {
        label: 'method',
        insertText: 'method',
        detail: 'string',
        documentation: 'HTTP method (e.g. "GET", "POST", "PUT"). Modifying this in a pre-request script overrides the selected method.',
    },
    {
        label: 'headers',
        insertText: 'headers',
        detail: 'Record<string, string>',
        documentation: 'Request headers as a plain object. Add, modify, or delete entries in a pre-request script to control what headers are sent.\n\nExample: orpheus.request.headers["X-Trace-Id"] = "abc123"',
    },
    {
        label: 'body',
        insertText: 'body',
        detail: 'string | undefined',
        documentation: 'Serialised request body as a string (undefined for GET/HEAD or requests with no body). Modify in a pre-request script to override the body.',
    },
]

const responseMembers: CompletionItem[] = [
    {
        label: 'status',
        insertText: 'status',
        detail: 'number',
        documentation: 'HTTP status code (e.g. 200, 201, 404, 500). Use this to assert expected status codes in test scripts.\n\nExample: if (orpheus.response.status !== 200) throw new Error("Expected 200");',
    },
    {
        label: 'statusText',
        insertText: 'statusText',
        detail: 'string',
        documentation: 'HTTP status text that accompanies the status code (e.g. "OK", "Not Found", "Internal Server Error").',
    },
    {
        label: 'data',
        insertText: 'data',
        detail: 'unknown',
        documentation: 'Parsed response body. JSON responses are parsed into an object/array. For other content types, this may be a string or null.\n\nExample: const id = orpheus.response.data.id;',
    },
    {
        label: 'headers',
        insertText: 'headers',
        detail: 'Record<string, string>',
        documentation: 'Response headers as a plain object (header names are lowercased).\n\nExample: const contentType = orpheus.response.headers["content-type"];',
    },
    {
        label: 'durationMs',
        insertText: 'durationMs',
        detail: 'number | undefined',
        documentation: 'Total response time in milliseconds from request start to last byte received.',
    },
]

/**
 * Members of a variable scope.
 *
 * Every scope (request, environment, collection, globals) exposes the same
 * four methods, so they all point at this one list.
 */
const scopeMembers: CompletionItem[] = [
    {
        label: 'get',
        insertText: 'get()',
        detail: '(name: string) => unknown',
        documentation: 'Read a variable from this scope only. Returns undefined when this scope does not define it.',
    },
    {
        label: 'set',
        insertText: 'set()',
        detail: '(name: string, value: unknown, options?: { secret?: boolean }) => void',
        documentation: 'Write a variable into this scope. In a pre-request script, {{placeholders}} in this request use the new value. Later requests in a collection run see it too. Pass { secret: true } to mark it secret, so it is masked like other secrets.',
    },
    {
        label: 'unset',
        insertText: 'unset()',
        detail: '(name: string) => void',
        documentation: 'Remove a variable from this scope.',
    },
    {
        label: 'has',
        insertText: 'has()',
        detail: '(name: string) => boolean',
        documentation: 'Whether this scope defines the given variable.',
    },
]

export const orpheusCompletions: CompletionMap = {
    'orpheus.':                   orpheusMembers,
    'orpheus.request.':           requestMembers,
    'orpheus.response.':          responseMembers,
    'orpheus.variables.':         scopeMembers,
    'orpheus.planVariables.':     scopeMembers,
    'orpheus.environment.':       scopeMembers,
    'orpheus.collectionVariables.': scopeMembers,
    'orpheus.globals.':           scopeMembers,
    'orpheus.step.':              stepMembers,
}
