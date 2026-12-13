/**
 * Transport-agnostic OAuth 2.0 pieces.
 *
 * Everything here is pure: building URLs, shaping token requests, deciding
 * whether a cached token is still usable. The actual network calls and the
 * browser window for interactive grants live in the main process, behind
 * {@link OAuth2TokenProvider}, because only it can open a window or talk to an
 * arbitrary host without CORS getting in the way.
 */

import {
    OAuth2AuthConfig,
} from '../authentication/authConfig';

import {
    OAuth2ClientAuthentication,
    OAuth2GrantType,
    OAuth2Token,
} from '../authentication/authCommon';

import type { VariableScopes } from './variableScopes';

/**
 * Seconds of headroom before a token's stated expiry at which it is treated as
 * already expired.
 *
 * Without this, a token that expires during the request's own flight time would
 * be sent anyway and come back 401.
 */
export const TOKEN_EXPIRY_SKEW_MS = 30_000;

/**
 * A fully resolved OAuth configuration: every `ValueOrVariable` flattened to
 * the string it resolves to, ready to put on the wire.
 */
export interface ResolvedOAuth2Config {
    grantType: OAuth2GrantType;
    authorizationUrl: string;
    tokenUrl: string;
    redirectUri: string;
    clientId: string;
    clientSecret: string;
    scope: string;
    username: string;
    password: string;
    usePkce: boolean;
    clientAuthentication: OAuth2ClientAuthentication;
}

/**
 * Obtains access tokens on behalf of the request runner.
 *
 * Implemented in the renderer by an IPC shim and in the main process by the
 * service that actually performs the flows.
 */
export interface OAuth2TokenProvider {
    getAccessToken(config: OAuth2AuthConfig, scopes: VariableScopes): Promise<OAuth2Token>;
}

export class OAuth2Common {
    //#region private
    private static expiresAt(expiresIn: unknown, now: number = Date.now()): number | undefined {
        const seconds = Number(expiresIn);
        return Number.isFinite(seconds) && seconds > 0 ? now + seconds * 1000 : undefined;
    }
    //#endregion

    //#region public
    public static resolveConfig(
        config: OAuth2AuthConfig,
        resolveValue: (value: any) => string,
    ): ResolvedOAuth2Config {
        return {
            grantType: config.grantType,
            authorizationUrl: resolveValue(config.authorizationUrl),
            tokenUrl: resolveValue(config.tokenUrl),
            redirectUri: resolveValue(config.redirectUri),
            clientId: resolveValue(config.clientId),
            clientSecret: resolveValue(config.clientSecret),
            scope: resolveValue(config.scope),
            username: resolveValue(config.username),
            password: resolveValue(config.password),
            usePkce: config.usePkce,
            clientAuthentication: config.clientAuthentication,
        };
    }

    /**
     * Whether a cached token can still be used.
     *
     * A token with no stated expiry is trusted; some servers issue long-lived
     * tokens without an `expires_in`, and guessing an expiry would force a needless
     * round trip on every request.
     */
    public static isTokenUsable(token: OAuth2Token | undefined, now: number = Date.now()): boolean {
        if (!token?.accessToken) return false;
        if (token.expiresAt === undefined) return true;
        return token.expiresAt - TOKEN_EXPIRY_SKEW_MS > now;
    }

    /**
     * Converts a token endpoint's JSON response into an {@link OAuth2Token}. A
     * refresh response without `refresh_token` keeps the one in `previous`, since
     * many servers send it only once.
     */
    public static tokenFromResponse(
        payload: any,
        previous?: OAuth2Token,
        now: number = Date.now(),
    ): OAuth2Token {
        const accessToken = payload?.access_token;
        if (typeof accessToken !== 'string' || !accessToken) {
            throw new Error('Token endpoint response contained no access_token.');
        }

        return {
            accessToken,
            tokenType: typeof payload.token_type === 'string' ? payload.token_type : 'Bearer',
            refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : previous?.refreshToken,
            expiresAt: OAuth2Common.expiresAt(payload.expires_in, now),
            scope: typeof payload.scope === 'string' ? payload.scope : previous?.scope,
        };
    }

    public static authorizationUrl(
        config: ResolvedOAuth2Config,
        state: string,
        codeChallenge?: string,
    ): string {
        const url = new URL(config.authorizationUrl);

        url.searchParams.set(
            'response_type',
            config.grantType === OAuth2GrantType.IMPLICIT ? 'token' : 'code',
        );
        url.searchParams.set('client_id', config.clientId);
        url.searchParams.set('redirect_uri', config.redirectUri);
        url.searchParams.set('state', state);
        if (config.scope) url.searchParams.set('scope', config.scope);

        if (codeChallenge) {
            url.searchParams.set('code_challenge', codeChallenge);
            url.searchParams.set('code_challenge_method', 'S256');
        }

        return url.toString();
    }

    public static tokenRequest(
        config: ResolvedOAuth2Config,
        params: Record<string, string>,
        encodeBasic: (value: string) => string,
    ): { body: string; headers: Record<string, string> } {
        const form = new URLSearchParams(params);
        const headers: Record<string, string> = {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
        };

        if (config.clientAuthentication === OAuth2ClientAuthentication.HEADER && config.clientId) {
            headers.Authorization = `Basic ${encodeBasic(`${config.clientId}:${config.clientSecret}`)}`;
        } else {
            if (config.clientId) form.set('client_id', config.clientId);
            if (config.clientSecret) form.set('client_secret', config.clientSecret);
        }

        return { body: form.toString(), headers };
    }

    public static tokenRequestParams(
        config: ResolvedOAuth2Config,
        extras: { code?: string; codeVerifier?: string; refreshToken?: string } = {},
    ): Record<string, string> {
        if (extras.refreshToken) {
            const params: Record<string, string> = {
                grant_type: 'refresh_token',
                refresh_token: extras.refreshToken,
            };
            if (config.scope) params.scope = config.scope;
            return params;
        }

        switch (config.grantType) {
            case OAuth2GrantType.AUTHORIZATION_CODE: {
                const params: Record<string, string> = {
                    grant_type: 'authorization_code',
                    code: extras.code ?? '',
                    redirect_uri: config.redirectUri,
                };
                if (extras.codeVerifier) params.code_verifier = extras.codeVerifier;
                return params;
            }

            case OAuth2GrantType.PASSWORD: {
                const params: Record<string, string> = {
                    grant_type: 'password',
                    username: config.username,
                    password: config.password,
                };
                if (config.scope) params.scope = config.scope;
                return params;
            }

            case OAuth2GrantType.CLIENT_CREDENTIALS:
            default: {
                const params: Record<string, string> = { grant_type: 'client_credentials' };
                if (config.scope) params.scope = config.scope;
                return params;
            }
        }
    }

    /**
     * Extracts the authorization code (or implicit token) from a redirect URL.
     *
     * Implicit grants return values in the fragment rather than the query string,
     * so both are inspected.
     */
    public static parseRedirect(
        redirectUrl: string,
        expectedState: string,
    ): { code?: string; token?: OAuth2Token; error?: string } {
        let parsed: URL;
        try {
            parsed = new URL(redirectUrl);
        } catch {
            return { error: `Could not parse redirect URL: ${redirectUrl}` };
        }

        const fragment = new URLSearchParams(parsed.hash.replace(/^#/, ''));
        const read = (key: string) => parsed.searchParams.get(key) ?? fragment.get(key);

        const error = read('error');
        if (error) {
            const description = read('error_description');
            return { error: description ? `${error}: ${description}` : error };
        }

        const state = read('state');
        if (state !== expectedState) {
            return { error: 'Authorization response state did not match the request. The sign-in was discarded.' };
        }

        const accessToken = read('access_token');
        if (accessToken) {
            return {
                token: {
                    accessToken,
                    tokenType: read('token_type') ?? 'Bearer',
                    expiresAt: OAuth2Common.expiresAt(read('expires_in')),
                    scope: read('scope') ?? undefined,
                },
            };
        }

        const code = read('code');
        if (code) return { code };

        return { error: 'Authorization response contained neither a code nor a token.' };
    }
    //#endregion
}
