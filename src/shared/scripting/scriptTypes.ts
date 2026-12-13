/**
 * Type declarations for the `orpheus` helper, as the script editor sees them.
 *
 * Injected into the editor's TypeScript service, they drive completions,
 * hover docs and error checking. They must describe exactly what
 * `sandboxPrelude.ts` provides at run time: `scriptTypes.test.ts` checks
 * every runtime member is declared, and type-checks typical scripts against
 * them so a valid script never shows an error. No DOM lib, matching the
 * sandbox.
 */
export const ORPHEUS_DTS = `
/** The request as it will be sent. A pre-request script may change any field. */
interface ScriptRequest {
  /** The fully resolved URL. Changing it in a pre-request script changes where the request goes. */
  url: string;
  /** HTTP method, e.g. "GET" or "POST". */
  method: string;
  /** Request headers. Add, change or delete entries freely. */
  headers: Record<string, string>;
  /** Serialized request body; undefined for requests without one. */
  body?: string;
}

/** The response, in test scripts. Changes to it stay inside the script. */
interface ScriptResponse {
  /** HTTP status code, e.g. 200 or 404. */
  status: number;
  /** HTTP status text, e.g. "OK". */
  statusText: string;
  /** Parsed body: an object or array for JSON responses, otherwise a string. */
  data: any;
  /** Response headers, with lowercase names. */
  headers: Record<string, string>;
  /** Total request duration in milliseconds. */
  durationMs?: number;
}

/** Read and write access to one variable scope. */
interface ScriptVariableScope {
  /** Reads a variable from this scope only; undefined when it isn't set. */
  get(name: string): any;
  /**
   * Writes a variable into this scope. Values are stored as JSON data.
   * In a pre-request script, {{placeholders}} in this request use the new value.
   * Pass { secret: true } to mark it secret, so it is masked like other secrets.
   * @example orpheus.environment.set('token', orpheus.response.data.token, { secret: true });
   */
  set(name: string, value: unknown, options?: { secret?: boolean }): void;
  /** Removes a variable from this scope. */
  unset(name: string): void;
  /** Whether this scope defines the variable. */
  has(name: string): boolean;
}

/** The JSON Schema subset toMatchSchema checks. */
interface JsonSchema {
  /** One type, or several: 'string', 'number', 'integer', 'boolean', 'object', 'array', 'null'. */
  type?: string | string[];
  /** Schemas for an object's properties. */
  properties?: Record<string, JsonSchema>;
  /** Properties the object must have. */
  required?: string[];
  /** false forbids properties not listed; a schema checks them. */
  additionalProperties?: boolean | JsonSchema;
  /** Schema every array item must match. */
  items?: JsonSchema;
  /** Allowed values. */
  enum?: unknown[];
  /** The only allowed value. */
  const?: unknown;
  /** The value must match at least one of these. */
  anyOf?: JsonSchema[];
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  /** A regular expression the string must match. */
  pattern?: string;
}

/** Matchers returned by orpheus.expect(). Each throws when it fails. */
interface OrpheusMatchers {
  /** Strict equality (Object.is). */
  toBe(expected: unknown): void;
  /** Deep structural equality. */
  toEqual(expected: unknown): void;
  /** The value is truthy. */
  toBeTruthy(): void;
  /** The value is falsy. */
  toBeFalsy(): void;
  /** The value is null or undefined. */
  toBeNullish(): void;
  /** A string contains the text, or an array contains an equal item. */
  toContain(expected: unknown): void;
  /** A number greater than the given one. */
  toBeGreaterThan(expected: number): void;
  /** A number less than the given one. */
  toBeLessThan(expected: number): void;
  /** An object has the given own property. */
  toHaveProperty(name: string): void;
  /** A string matches the pattern. */
  toMatch(pattern: RegExp | string): void;
  /**
   * The value matches a JSON Schema. A failure lists each problem with its path.
   * @example orpheus.expect(orpheus.response.data).toMatchSchema({ type: 'object', required: ['data'] });
   */
  toMatchSchema(schema: JsonSchema): void;
}

/** In an invariant suite's rules: the step just taken. */
interface ExplorationStep {
  /** 1 for the first action after setup. */
  index: number;
  /** The request's name. */
  action: string;
  /** The values the step's inputs got, by variable name. */
  inputs: Record<string, any>;
  /** The step's response: status 0 when none came back. */
  response: { status: number; data: any };
}

/** In an invariant suite's rule: the answer to a request it reads, after the step. */
interface ExplorationProbe {
  status: number;
  data: any;
}

/** A fluent assertion. Prefix a matcher with .not to negate it. */
interface OrpheusExpectation extends OrpheusMatchers {
  /** Negates the matcher that follows: orpheus.expect(x).not.toBe(0). */
  not: OrpheusMatchers;
}

/** The \`orpheus\` helper available in every script. */
declare const orpheus: {
  /** The request as it will be sent. Mutable in pre-request scripts. */
  readonly request: ScriptRequest;
  /** The response. Set in test scripts; undefined in pre-request scripts. */
  readonly response: ScriptResponse;
  /** Variables for this run only. Highest precedence; they chain to later requests in a collection run. */
  readonly variables: ScriptVariableScope;
  /** The execution plan's variables, when the request runs in one. Above the environment; changes last for the run only. */
  readonly planVariables: ScriptVariableScope;
  /** The active environment's variables. Saved after the run. */
  readonly environment: ScriptVariableScope;
  /** The collection's variables. Saved with the collection. */
  readonly collectionVariables: ScriptVariableScope;
  /** Application-wide variables, lowest precedence. Saved after the run. */
  readonly globals: ScriptVariableScope;
  /** Reads a variable the way requests resolve it: run, plan, environment, collection, then globals. */
  resolve(name: string): any;
  /**
   * Logs values to the Scripts panel. Strings are shown as they are, other values as JSON.
   * @example orpheus.log('status', orpheus.response.status);
   */
  log(...values: unknown[]): void;
  /**
   * Declares a named test. A failed expectation fails this test only; the rest still run.
   * @example orpheus.test('returns 200', () => orpheus.expect(orpheus.response.status).toBe(200));
   */
  test(name: string, fn: () => void): void;
  /**
   * Starts an assertion.
   * @example orpheus.expect(orpheus.response.data.items).toContain('a');
   */
  expect(actual: unknown): OrpheusExpectation;
  /** In an invariant suite's rules: the step just taken. Undefined in other scripts. */
  readonly step?: ExplorationStep;
  /**
   * In an invariant suite's rule: the answers to the requests it reads, after the step, by request name.
   * @example const total = orpheus.probes['List accounts'].data.reduce((sum, a) => sum + a.balance, 0);
   */
  readonly probes?: Record<string, ExplorationProbe>;
  /**
   * In an invariant suite's rule: what the rule keeps track of, its own. Write to it freely; it lasts for the run.
   * @example orpheus.model.deposited = (orpheus.model.deposited ?? 0) + orpheus.step.inputs.deposit;
   */
  readonly model?: Record<string, any>;
  /**
   * Declares a rule, in a suite saved as one rules script. A rule's own code needs no call to it.
   * @example orpheus.invariant('no negative balance', () => orpheus.expect(balance).not.toBeLessThan(0));
   */
  invariant?(name: string, fn: () => void): void;
};
`;
