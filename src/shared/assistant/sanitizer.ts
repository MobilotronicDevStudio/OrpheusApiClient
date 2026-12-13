/**
 * Removes secrets from anything the assistant's MCP server hands to a model.
 *
 * Applied to every tool result and every error message before it leaves the
 * server. The bias is deliberate: over-redacting costs the model some context,
 * leaking costs the user a credential, so every rule errs towards removal and
 * there is no switch to turn any of it off.
 *
 * Pure and dependency-free so it runs in either process and is unit-testable.
 */

export interface SecretValue {
    /** Variable or field name, shown in the redaction marker. */
    name: string;
    value: string;
}

/** Marker for a value whose origin is a structural rule rather than a known secret. */
export const REDACTED = '[REDACTED]';

/**
 * Known secrets shorter than this are not searched for as substrings.
 *
 * Replacing every `1` or `on` in a response would destroy it for no benefit;
 * such values are still removed wherever a structural rule (header, key name)
 * applies to them.
 */
export const MIN_SECRET_LENGTH = 4;

/**
 * Name fragments that mark a key, header, or variable as sensitive anywhere in
 * the name once separators are removed: `x-api-key`, `accessToken` and
 * `client_secret` all match.
 */
const SENSITIVE_FRAGMENTS = [
    'password', 'passwd', 'passphrase', 'secret', 'token', 'apikey', 'authorization',
    'credential', 'privatekey', 'signature', 'cookie', 'session', 'bearer',
];

/**
 * Whole words that mark a name as sensitive only when they stand alone, since
 * as substrings they are too common (`author`, `passenger`, `footprint`).
 */
const SENSITIVE_WORDS = new Set(['auth', 'pass', 'pwd', 'pin', 'sid', 'jwt', 'cvv', 'ssn', 'otp']);

/** Headers redacted whatever their value looks like. */
const SENSITIVE_HEADERS = new Set([
    'authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key',
]);

/** JWT: three base64url segments, the first an encoded JSON object. */
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g;

const AUTH_SCHEME_PATTERN = /\b(Bearer|Basic|Digest|NTLM|Negotiate)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;

/**
 * A `"key": "value"` pair inside text that is not valid JSON: a body
 * template holding `{{placeholders}}`, or a JSON fragment in an error message.
 */
const JSONISH_PAIR_PATTERN = /("([^"\\\n]{1,64})"\s*:\s*)"((?:[^"\\\n]|\\.)*)"/g;

/** A `key=value` pair inside text: a query string, a form body, a log line. */
const ASSIGNMENT_PATTERN = /(^|[\s?&;,(])([A-Za-z_][\w.-]{0,63})=([^&\s"';,)]+)/g;

/**
 * Splits a name into lowercase words across camelCase, snake_case, kebab-case
 * and dotted boundaries.
 */
function wordsOf(name: string): string[] {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
}

export function isSensitiveName(name: string): boolean {
    const words = wordsOf(name);
    if (words.some(word => SENSITIVE_WORDS.has(word))) return true;

    const joined = words.join('');
    return SENSITIVE_FRAGMENTS.some(fragment => joined.includes(fragment));
}

/**
 * Whether a header, query parameter or form field carries a credential.
 *
 * Beyond the sensitive names, a name ending in "key" (X-Key,
 * subscription-key) nearly always is one in these positions. JSON keys keep
 * the narrower {@link isSensitiveName}, since a field called `key` there is
 * rarely a secret.
 */
export function isCredentialName(name: string): boolean {
    return isSensitiveName(name) || /(^|[-_\s])key$/i.test(name.trim());
}

export function isSensitiveHeader(name: string): boolean {
    return SENSITIVE_HEADERS.has(name.toLowerCase()) || isCredentialName(name);
}

/** UTF-8 safe base64, without relying on Node's `Buffer`. */
function toBase64(value: string): string {
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Applies the redaction rules to text, headers, URLs, JSON and bodies.
 *
 * Construct one per tool call with every secret the app currently holds, so a
 * value written moments ago (a fresh OAuth token) is already covered.
 */
export class Sanitizer {
    //#region private
    /** Every encoded form of every known secret, longest first. */
    private readonly needles: { form: string; marker: string }[];

    private readonly needlePattern: RegExp | null;

    private readonly markerByForm: Map<string, string>;
    //#endregion

    //#region constructor
    constructor(secrets: SecretValue[] = []) {
        const forms = new Map<string, string>();

        for (const { name, value } of secrets) {
            if (typeof value !== 'string' || value.length < MIN_SECRET_LENGTH) continue;
            const marker = `[REDACTED:${name}]`;

            // A secret can surface as sent (raw), inside serialized JSON
            // (escaped), inside a URL or form body (percent-encoded), or inside
            // a Basic header or a token blob (base64 and base64url).
            const base64 = toBase64(value);
            const variants = [
                value,
                JSON.stringify(value).slice(1, -1),
                encodeURIComponent(value),
                base64,
                base64.replace(/=+$/, ''),
                base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
            ];

            for (const form of variants) {
                if (form.length >= MIN_SECRET_LENGTH && !forms.has(form)) forms.set(form, marker);
            }
        }

        // Longest first, so a secret that contains another is replaced whole.
        this.needles = [...forms.entries()]
            .sort((a, b) => b[0].length - a[0].length)
            .map(([form, marker]) => ({ form, marker }));
        this.markerByForm = forms;
        this.needlePattern = this.needles.length
            ? new RegExp(this.needles.map(n => escapeRegExp(n.form)).join('|'), 'g')
            : null;
    }
    //#endregion

    //#region public
    findSecrets(text: string): string[] {
        if (!text || !this.needlePattern) return [];
        const names = new Set<string>();
        for (const match of text.match(this.needlePattern) ?? []) {
            const marker = this.markerByForm.get(match);
            if (marker) names.add(marker.slice('[REDACTED:'.length, -1));
        }
        return [...names];
    }

    /** Replaces the known secrets in the text, in any encoded form, and nothing else. */
    hideKnownSecrets(text: string): string {
        if (!text || !this.needlePattern) return text;
        return text.replace(this.needlePattern, match => this.markerByForm.get(match) ?? REDACTED);
    }

    sanitizeText(text: string): string {
        if (!text) return text;

        let result = this.needlePattern
            ? text.replace(this.needlePattern, match => this.markerByForm.get(match) ?? REDACTED)
            : text;

        result = result
            .replace(PRIVATE_KEY_PATTERN, REDACTED)
            .replace(JWT_PATTERN, REDACTED)
            .replace(AUTH_SCHEME_PATTERN, (_match, scheme: string) => `${scheme} ${REDACTED}`)
            // Structural rules for text that never parsed as JSON or a form:
            // a sensitive key's value goes even when the value is unknown.
            .replace(JSONISH_PAIR_PATTERN, (match, prefix: string, key: string) =>
                isSensitiveName(key) ? `${prefix}"${REDACTED}"` : match)
            .replace(ASSIGNMENT_PATTERN, (match, lead: string, key: string) =>
                isSensitiveName(key) ? `${lead}${key}=${REDACTED}` : match);

        return result;
    }

    sanitizeHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string | string[]> {
        const result: Record<string, string | string[]> = {};

        for (const [name, value] of Object.entries(headers)) {
            if (value === undefined) continue;

            if (isSensitiveHeader(name)) {
                result[name] = REDACTED;
            } else {
                result[name] = Array.isArray(value) ? value.map(v => this.sanitizeText(v)) : this.sanitizeText(value);
            }
        }

        return result;
    }

    /**
     * Redacts URL credentials and sensitive query parameters.
     *
     * Unparseable input (a template still holding `{{placeholders}}`, say) is
     * treated as text rather than rejected.
     */
    sanitizeUrl(url: string): string {
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            return this.sanitizeText(url);
        }

        if (parsed.username) parsed.username = REDACTED;
        if (parsed.password) parsed.password = REDACTED;

        for (const key of [...new Set(parsed.searchParams.keys())]) {
            if (isCredentialName(key)) parsed.searchParams.set(key, REDACTED);
        }

        // URL serialization percent-encodes braces; templates read better as written.
        const serialized = parsed.toString().replace(/%7B/gi, '{').replace(/%7D/gi, '}');
        return this.sanitizeText(serialized);
    }

    /**
     * Walks parsed JSON, removing values under sensitive keys whatever their
     * type, and sanitizing every remaining string. Returns a copy.
     */
    sanitizeJson(value: unknown): unknown {
        if (typeof value === 'string') return this.sanitizeText(value);
        if (Array.isArray(value)) return value.map(item => this.sanitizeJson(item));

        if (value && typeof value === 'object') {
            const result: Record<string, unknown> = {};
            for (const [key, child] of Object.entries(value)) {
                result[key] = isSensitiveName(key) ? REDACTED : this.sanitizeJson(child);
            }
            return result;
        }

        return value;
    }

    /**
     * Sanitizes a body according to its content type.
     *
     * JSON is redacted structurally, form bodies per field, everything else as
     * text. A body that claims to be JSON but does not parse falls back to text.
     */
    sanitizeBody(body: string, contentType?: string): string {
        if (!body) return body;
        const type = (contentType ?? '').toLowerCase();

        if (type.includes('json') || (!type && /^\s*[[{]/.test(body))) {
            try {
                return JSON.stringify(this.sanitizeJson(JSON.parse(body)), null, 2);
            } catch {
                return this.sanitizeText(body);
            }
        }

        if (type.includes('x-www-form-urlencoded')) {
            const form = new URLSearchParams(body);
            const result = new URLSearchParams();
            for (const [key, value] of form) {
                result.append(key, isCredentialName(key) ? REDACTED : this.sanitizeText(value));
            }
            return this.sanitizeText(result.toString());
        }

        return this.sanitizeText(body);
    }
    //#endregion
}

/**
 * Picks the variables whose values must be treated as secret.
 *
 * A variable counts when the user marked it secret or its name looks
 * sensitive. Values that are not strings are stringified, since a numeric PIN
 * is as secret as a textual one.
 */
export function secretsFromVariables(
    variables: { name: string; value: unknown; secret?: boolean }[],
): SecretValue[] {
    return variables
        .filter(variable => variable.secret || isSensitiveName(variable.name))
        .filter(variable => variable.value !== undefined && variable.value !== null && variable.value !== '')
        .map(variable => ({
            name: variable.name,
            value: typeof variable.value === 'string' ? variable.value : JSON.stringify(variable.value),
        }));
}
