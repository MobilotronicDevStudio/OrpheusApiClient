/**
 * Layered variable lookup shared by the request runner and the scripting API.
 *
 * Five scopes participate in resolution. Highest precedence first:
 *
 * 1. `request`: variables defined on the request itself
 * 2. `plan`: the variables of the execution plan being run, if any
 * 3. `environment`: the active environment
 * 4. `collection`: variables defined on the owning collection
 * 5. `globals`: the application-wide store
 *
 * The order matters in both directions: a lookup walks it top-down and stops at
 * the first scope that defines the name, while a script writing to a specific
 * scope must not silently land in a different one.
 */

import { Dictionary } from '../common/dictionary';
import type { ValueOrVariable } from '../common/valueOrVariable';

/** Scope names, ordered from highest to lowest precedence. */
export const VARIABLE_SCOPE_ORDER = ['request', 'plan', 'environment', 'collection', 'globals'] as const;

export type VariableScopeName = (typeof VARIABLE_SCOPE_ORDER)[number];

/** Matches a `{{variableName}}` placeholder, tolerating inner whitespace. */
export const VARIABLE_PATTERN = /\{\{\s*([^}\s]+)\s*\}\}/g;

/**
 * Strips whitespace and any `{{ }}` wrapping from a variable name.
 *
 * Users naturally type `{{breed_id}}` into a variable's name field, the same
 * way they reference it. Stored that way, the name never matches the
 * placeholder's inner `breed_id`, so editors normalize on save and lookups
 * tolerate files written before they did.
 */
export function normalizeVariableName(name: string): string {
    const trimmed = name.trim();
    const wrapped = /^\{\{\s*(.*?)\s*\}\}$/.exec(trimmed);
    return wrapped ? wrapped[1] : trimmed;
}

export interface VariableSuggestion {
    name: string;
    /** The scope that actually wins for this name. */
    scope: VariableScopeName;
    value: string;
}

/** Backing dictionaries for each scope. Any scope may be absent. */
export interface VariableScopeSources {
    request?: Dictionary<string, any>;
    plan?: Dictionary<string, any>;
    environment?: Dictionary<string, any>;
    collection?: Dictionary<string, any>;
    globals?: Dictionary<string, any>;
}

/**
 * A resolved view over the variable scopes.
 *
 * Instances hold live references to the caller's dictionaries: writes through
 * {@link set} mutate the underlying store, which is what lets a pre-request
 * script's `orpheus.globals.set()` be visible to the requests that follow.
 */
export class VariableScopes {
    //#region private
    private readonly sources: VariableScopeSources;

    /**
     * Scopes mutated since construction.
     *
     * The renderer persists environments and globals to disk, but only when a
     * script actually changed something; writing on every request would churn
     * the user's files for no reason.
     */
    private readonly dirty = new Set<VariableScopeName>();

    private readonly secrets = new Map<VariableScopeName, Set<string>>();

    /** Counts writes, so a caller can tell whether anything changed in between. */
    private writes = 0;

    private scope(name: VariableScopeName): Dictionary<string, any> | undefined {
        return this.sources[name];
    }

    /**
     * The key a variable is stored under: the bare name, or the `{{name}}`
     * form older builds saved.
     */
    private keyIn(dictionary: Dictionary<string, any>, name: string): string | undefined {
        if (dictionary.has(name)) return name;
        return dictionary.keys().find(key => normalizeVariableName(key) === name);
    }
    //#endregion

    //#region constructor
    constructor(sources: VariableScopeSources = {}) {
        this.sources = sources;
    }
    //#endregion

    //#region public
    get writeCount(): number {
        return this.writes;
    }

    get(name: string): unknown {
        for (const scopeName of VARIABLE_SCOPE_ORDER) {
            const dictionary = this.scope(scopeName);
            if (!dictionary) continue;
            if (dictionary.has(name)) return dictionary.get(name);
            // A key saved as `{{name}}` by an older build still counts.
            const wrappedKey = dictionary.keys().find(key => normalizeVariableName(key) === name);
            if (wrappedKey !== undefined) return dictionary.get(wrappedKey);
        }
        return undefined;
    }

    getIn(scopeName: VariableScopeName, name: string): unknown {
        const dictionary = this.scope(scopeName);
        if (!dictionary) return undefined;
        const key = this.keyIn(dictionary, name);
        return key === undefined ? undefined : dictionary.get(key);
    }

    /**
     * Writes a variable into one specific scope.
     *
     * Writing to a scope the caller did not supply is a no-op rather than an
     * error: a script calling `orpheus.collectionVariables.set()` on a request
     * run outside any collection should not blow up mid-run.
     */
    set(scopeName: VariableScopeName, name: string, value: unknown): boolean {
        const dictionary = this.scope(scopeName);
        if (!dictionary) return false;
        // A key saved as `{{name}}` by an older build is replaced, not shadowed.
        const legacy = this.keyIn(dictionary, name);
        if (legacy !== undefined && legacy !== name) dictionary.remove(legacy);
        dictionary.set(name, value);
        this.dirty.add(scopeName);
        this.writes++;
        return true;
    }

    /**
     * Records that a script wants a variable treated as secret. The flag is
     * kept by the owner of the scope (environment, collection or globals),
     * which applies {@link secretsMarked} when it saves.
     */
    markSecret(scopeName: VariableScopeName, name: string): void {
        if (!this.secrets.has(scopeName)) this.secrets.set(scopeName, new Set());
        this.secrets.get(scopeName)!.add(name);
        this.dirty.add(scopeName);
    }

    secretsMarked(): Partial<Record<VariableScopeName, string[]>> {
        return Object.fromEntries([...this.secrets].map(([scope, names]) => [scope, [...names]]));
    }

    unset(scopeName: VariableScopeName, name: string): boolean {
        const dictionary = this.scope(scopeName);
        const key = dictionary ? this.keyIn(dictionary, name) : undefined;
        if (key === undefined || !dictionary!.remove(key)) return false;
        this.dirty.add(scopeName);
        this.writes++;
        return true;
    }

    /** Whether the caller supplied this scope, i.e. whether writes to it can land. */
    hasScope(scopeName: VariableScopeName): boolean {
        return this.scope(scopeName) !== undefined;
    }

    /**
     * A deep copy of every scope the caller supplied, as plain records. Scopes
     * the caller left out stay out, so writes to them still don't land.
     */
    snapshot(): Partial<Record<VariableScopeName, Record<string, unknown>>> {
        const copy: Partial<Record<VariableScopeName, Record<string, unknown>>> = {};
        for (const scopeName of VARIABLE_SCOPE_ORDER) {
            const dictionary = this.scope(scopeName);
            if (dictionary) copy[scopeName] = copyPlain(dictionary.items) as Record<string, unknown>;
        }
        return copy;
    }

    dirtyScopes(): VariableScopeName[] {
        return [...this.dirty];
    }

    /**
     * Substitutes every `{{name}}` placeholder with its resolved value.
     *
     * Values are inserted verbatim; percent-encoding happens later, and only
     * where the surrounding syntax requires it, so a variable holding
     * `https://host` stays a usable URL prefix.
     *
     * Unknown placeholders are left untouched so the user sees the literal
     * `{{name}}` in the sent request instead of a silently empty string.
     */
    resolve(text: string): string {
        if (!text || !text.includes('{{')) return text;

        return text.replace(VARIABLE_PATTERN, (match, rawName: string) => {
            const value = this.get(rawName.trim());
            return value === undefined ? match : String(value);
        });
    }

    /**
     * Resolves an auth value: a literal, whose `{{placeholders}}` get the
     * same substitution as the rest of a request, or a variable reference.
     */
    resolveValue(value: ValueOrVariable | undefined): string {
        if (!value) return '';
        if (value.isLiteral()) return this.resolve(value.value || '');
        if (value.isVariable()) {
            const resolved = this.get(value.variableName!);
            return resolved === undefined ? '' : String(resolved);
        }
        return '';
    }

    /**
     * Every visible variable, with the scope that wins for each name.
     *
     * Walking the order in reverse and overwriting means the highest-precedence
     * scope is written last, so each name ends up labelled with the scope that
     * a lookup would actually return.
     */
    suggestions(): VariableSuggestion[] {
        const byName = new Map<string, VariableSuggestion>();

        for (const scopeName of [...VARIABLE_SCOPE_ORDER].reverse()) {
            this.scope(scopeName)?.forEach((key, value) => {
                const name = normalizeVariableName(key);
                if (name) byName.set(name, { name, scope: scopeName, value: stringifyValue(value) });
            });
        }

        return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
    }
    //#endregion
}

/**
 * Deep copy of plain data. Unlike `structuredClone` it reads through Vue's
 * reactive proxies, which is how the window's variables arrive.
 */
function copyPlain(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(copyPlain);
    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyPlain(item)]));
    }
    return value;
}

export function stringifyValue(value: unknown): string {
    if (value === null) return 'null';
    if (value === undefined) return '';
    if (typeof value === 'string') return value;
    try {
        return JSON.stringify(value) ?? String(value);
    } catch {
        return String(value);
    }
}
