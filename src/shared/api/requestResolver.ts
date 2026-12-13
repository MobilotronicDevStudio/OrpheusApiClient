import { ApiRequest } from "../models/api/apiRequest";
import { ApiAuthType } from "../models/api/apiAuthType";
import { ApiBodyType } from "../models/api/apiBodyType";
import { ApiRequestCommon } from "../models/api/apiRequestCommon";
import {
    AuthConfig,
    BasicAuthConfig,
    BearerAuthConfig,
    ApiKeyAuthConfig,
    NtlmAuthConfig,
    OAuth2AuthConfig,
} from "../authentication/authConfig";
import { ValueOrVariable } from "../common/valueOrVariable";
import { ResolvedApiRequest } from "../types/resolvedApiRequest";
import type { VariableScopes } from "./variableScopes";
import type { OAuth2TokenProvider } from "./oauth2";
import type { CookieJar } from "./cookieJar";

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface SerializedBody {
    body?: string;
    contentType?: string;
}

export interface RequestResolverOptions {
    request: ApiRequest;
    scopes: VariableScopes;
    /** The auth in effect, after inheritance. */
    auth: AuthConfig;
    oauth?: OAuth2TokenProvider;
}

/**
 * Turns a request into what goes out on the wire: the URL with its query,
 * the headers with auth, and the selected body version, every placeholder
 * resolved.
 *
 * Variables are read when {@link resolve} runs, so resolving again after a
 * script changed a variable picks up the new value.
 */
export class RequestResolver {
    //#region private
    private readonly request: ApiRequest;
    private readonly scopes: VariableScopes;
    private readonly auth: AuthConfig;
    private readonly oauth: OAuth2TokenProvider | undefined;

    /**
     * Substitutes every `{{name}}` placeholder with its resolved value.
     *
     * Values are inserted verbatim: percent-encoding happens later, and only
     * where the surrounding syntax requires it, so a variable holding
     * `https://host` stays a usable URL prefix. Unknown placeholders are left
     * as written, so the user sees `{{name}}` in the sent request instead of a
     * silently empty string.
     */
    private resolveVariables(text: string): string {
        return this.scopes.resolve(text);
    }

    private resolveValue(value: ValueOrVariable): string {
        return this.scopes.resolveValue(value);
    }

    private buildUrl(): string {
        let url = this.resolveVariables(this.request.URL);
        if (this.request.QueryParams.size === 0) return url;

        // URLSearchParams performs the one and only round of percent-encoding.
        const params = new URLSearchParams();
        this.request.QueryParams.forEach((key, value) => {
            params.append(this.resolveVariables(key), this.resolveVariables(String(value ?? '')));
        });

        const query = params.toString();
        if (query) url += (url.includes('?') ? '&' : '?') + query;
        return url;
    }

    /**
     * Serializes the selected body version into the exact bytes to send,
     * encoded according to its own body type.
     */
    private buildBody(): SerializedBody {
        if (!this.request.Body || this.request.Body.size === 0) return {};
        if (!BODY_METHODS.has(this.request.Verb)) return {};

        const version = ApiRequestCommon.selectedBody(this.request);
        if (!version) return {};

        switch (version.type) {
            case ApiBodyType.JSON:
                return { body: this.resolveVariables(String(version.content ?? '')), contentType: 'application/json' };
            case ApiBodyType.XML:
                return { body: this.resolveVariables(String(version.content ?? '')), contentType: 'application/xml' };
            case ApiBodyType.RAW:
                return { body: this.resolveVariables(String(version.content ?? '')), contentType: 'text/plain' };
            case ApiBodyType.FORM_URLENCODED:
                return this.urlEncodedBody(version.content);
            case ApiBodyType.FORM_DATA:
                return this.multipartBody(version.content);
            // File-backed bodies need a picker the UI does not have yet, so
            // there is nothing to send.
            case ApiBodyType.BINARY:
            case ApiBodyType.NONE:
            default:
                return {};
        }
    }

    private urlEncodedBody(content: unknown): SerializedBody {
        const params = new URLSearchParams();
        for (const [key, value] of ApiRequestCommon.readFormEntries(content)) {
            params.append(this.resolveVariables(key), this.resolveVariables(value));
        }
        return { body: params.toString(), contentType: 'application/x-www-form-urlencoded' };
    }

    private multipartBody(content: unknown): SerializedBody {
        const boundary = `----OrpheusFormBoundary${Math.random().toString(36).slice(2, 18)}`;
        const parts: string[] = [];
        for (const [key, value] of ApiRequestCommon.readFormEntries(content)) {
            const name = this.resolveVariables(key);
            parts.push(
                `--${boundary}\r\n` +
                `Content-Disposition: form-data; name="${name.replace(/"/g, '%22')}"\r\n\r\n` +
                `${this.resolveVariables(value)}\r\n`,
            );
        }
        parts.push(`--${boundary}--\r\n`);
        return { body: parts.join(''), contentType: `multipart/form-data; boundary=${boundary}` };
    }

    /**
     * The request's own headers, the body's content type unless one is
     * declared, and the auth headers.
     */
    private async buildHeaders(contentType?: string): Promise<Record<string, string>> {
        const headers: Record<string, string> = {};
        this.request.Headers.forEach((key, value) => {
            const name = this.resolveVariables(key).trim();
            if (name) headers[name] = this.resolveVariables(String(value ?? ''));
        });

        // Respect an explicit Content-Type from the user, whatever its casing.
        const hasContentType = Object.keys(headers).some(h => h.toLowerCase() === 'content-type');
        if (contentType && !hasContentType) headers['Content-Type'] = contentType;

        await this.addAuthHeaders(headers);
        return headers;
    }

    /**
     * Adds the auth headers. OAuth is the one asynchronous case: obtaining or
     * refreshing a token is a network round trip. NTLM is handled by the
     * executor, which runs the handshake.
     */
    private async addAuthHeaders(headers: Record<string, string>): Promise<void> {
        switch (this.auth.type) {
            case ApiAuthType.BASIC: {
                const basic = this.auth as BasicAuthConfig;
                const credentials = `${this.resolveValue(basic.username)}:${this.resolveValue(basic.password)}`;
                headers['Authorization'] = `Basic ${encodeBase64(credentials)}`;
                break;
            }
            case ApiAuthType.BEARER:
                headers['Authorization'] = `Bearer ${this.resolveValue((this.auth as BearerAuthConfig).token)}`;
                break;
            case ApiAuthType.APIKEY: {
                const apiKey = this.auth as ApiKeyAuthConfig;
                const value = this.resolveValue(apiKey.key);
                const headerName = this.resolveValue(apiKey.headerName);
                if (headerName) headers[headerName] = value;
                break;
            }
            case ApiAuthType.OAUTH2: {
                const config = this.auth as OAuth2AuthConfig;
                if (!this.oauth) {
                    throw new Error('OAuth 2.0 is configured for this request but no token provider is available.');
                }
                const token = await this.oauth.getAccessToken(config, this.scopes);
                headers['Authorization'] = `${config.headerPrefix?.trim() || 'Bearer'} ${token.accessToken}`;
                break;
            }
            default:
                break;
        }
    }

    /**
     * Carries what the executor needs to keep credentials safe: the API key
     * header to drop on a redirect, and the NTLM credentials for the handshake.
     */
    private addCredentialDetails(resolved: ResolvedApiRequest): void {
        if (this.auth.type === ApiAuthType.APIKEY) {
            const headerName = this.resolveValue((this.auth as ApiKeyAuthConfig).headerName);
            if (headerName) resolved.credentialHeaders = [headerName];
        }
        if (this.auth.type === ApiAuthType.NTLM) {
            const ntlm = this.auth as NtlmAuthConfig;
            resolved.ntlm = {
                username: this.resolveValue(ntlm.username),
                password: this.resolveValue(ntlm.password),
                domain: this.resolveValue(ntlm.domain),
            };
        }
    }
    //#endregion

    //#region constructor
    constructor(options: RequestResolverOptions) {
        this.request = options.request;
        this.scopes = options.scopes;
        this.auth = options.auth;
        this.oauth = options.oauth;
    }
    //#endregion

    //#region public
    /** Resolves the request as it stands, against the variables as they stand. */
    public async resolve(): Promise<ResolvedApiRequest> {
        const url = this.buildUrl();
        const { body, contentType } = this.buildBody();
        const headers = await this.buildHeaders(contentType);

        const resolved: ResolvedApiRequest = {
            url,
            method: this.request.Verb,
            headers,
            body,
            verifySSL: this.request.VerifySSL !== false,
            timeoutMs: this.request.TimeoutMs > 0 ? this.request.TimeoutMs : undefined,
            maxResponseBytes: this.request.MaxResponseMB > 0 ? Math.round(this.request.MaxResponseMB * 1024 * 1024) : undefined,
        };
        this.addCredentialDetails(resolved);
        return resolved;
    }
    //#endregion
}

/**
 * Merges the jar's matching cookies into the outgoing `Cookie` header.
 *
 * A `Cookie` header the user set explicitly wins: the jar appends only names
 * that header does not already carry, so a hand-written cookie is never
 * silently replaced by a stored one. Updates `resolved` in place.
 */
export function applyJarCookies(resolved: ResolvedApiRequest, jar?: CookieJar): void {
    if (!jar) return;

    const matching = jar.cookiesFor(resolved.url);
    if (matching.length === 0) return;

    const existingKey = Object.keys(resolved.headers).find(h => h.toLowerCase() === 'cookie');
    const existing = existingKey ? resolved.headers[existingKey] : '';
    const explicitNames = new Set(
        existing
            .split(';')
            .map(part => part.split('=')[0]?.trim())
            .filter(Boolean),
    );

    const additions = matching
        .filter(cookie => !explicitNames.has(cookie.name))
        .map(cookie => `${cookie.name}=${cookie.value}`);
    if (additions.length === 0) return;

    resolved.headers[existingKey ?? 'Cookie'] = existing ? `${existing}; ${additions.join('; ')}` : additions.join('; ');
}

/**
 * Base64-encodes a string in whichever process the runner is running in.
 *
 * The renderer has `btoa` (which only accepts latin1); the main process and
 * worker threads have `Buffer`. Preferring `Buffer` also means non-ASCII
 * credentials encode correctly as UTF-8 instead of throwing.
 */
function encodeBase64(value: string): string {
    if (typeof Buffer !== 'undefined') {
        return Buffer.from(value, 'utf-8').toString('base64');
    }
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    bytes.forEach(byte => { binary += String.fromCharCode(byte); });
    return btoa(binary);
}
