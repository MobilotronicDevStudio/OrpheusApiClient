/**
 * Gets OAuth 2.0 tokens from a token endpoint.
 *
 * Runs in plain Node, so both the app and the command line use it. Grants
 * that need a browser sign-in are given an {@link OAuth2SignIn}; the app
 * passes one that opens a window, and without one those grants fail.
 *
 * Token endpoint calls reuse {@link NodeHttpExecutor} so they inherit the same
 * redirect handling, timeouts, and TLS behaviour as ordinary requests.
 */

import { NodeHttpExecutor } from './nodeHttpExecutor';
import { OAuth2Common, type ResolvedOAuth2Config } from '../../shared/api/oauth2';
import { OAuth2GrantType, type OAuth2Token } from '../../shared/authentication/authCommon';

/** What a sign-in yields: a code to exchange, or the token itself for an implicit grant. */
export interface OAuth2SignInResult {
    code?: string;
    token?: OAuth2Token;
    codeVerifier?: string;
}

/** The browser sign-in the interactive grants need. */
export interface OAuth2SignIn {
    signIn(config: ResolvedOAuth2Config): Promise<OAuth2SignInResult>;
}

export class OAuth2Tokens {
    //#region private
    private readonly executor = new NodeHttpExecutor();

    /**
     * Pulls the RFC 6749 error fields out of a failed token response.
     *
     * Servers put the useful part in the body rather than the status line, so
     * surfacing it is the difference between a fixable message and a bare 400.
     */
    private static describeTokenFailure(data: unknown): string | undefined {
        const payload = typeof data === 'string' ? OAuth2Tokens.safeParseJson(data) : data;
        if (!payload || typeof payload !== 'object') {
            return typeof data === 'string' && data.trim() ? data.trim().slice(0, 300) : undefined;
        }

        const record = payload as Record<string, unknown>;
        const error = typeof record.error === 'string' ? record.error : undefined;
        const description = typeof record.error_description === 'string' ? record.error_description : undefined;

        if (error && description) return `${error}: ${description}`;
        return error ?? description;
    }

    private static safeParseJson(text: string): any {
        try {
            return JSON.parse(text);
        } catch {
            return undefined;
        }
    }

    /** Runs the sign-in, or explains that this grant can't run without one. */
    private static signIn(config: ResolvedOAuth2Config, signIn?: OAuth2SignIn): Promise<OAuth2SignInResult> {
        if (!signIn) {
            const grant = config.grantType === OAuth2GrantType.IMPLICIT ? 'implicit' : 'authorization code';
            return Promise.reject(new Error(`The OAuth 2.0 ${grant} grant needs a browser sign-in, which isn't available here.`));
        }
        return signIn.signIn(config);
    }

    /**
     * Posts to the token endpoint and parses the result. A response without a
     * refresh token keeps the one in `previous`, so a rotating token survives.
     */
    private async requestToken(
        config: ResolvedOAuth2Config,
        params: Record<string, string>,
        previous?: OAuth2Token,
    ): Promise<OAuth2Token> {
        if (!config.tokenUrl) {
            throw new Error('No token URL is configured for this OAuth 2.0 request.');
        }

        const { body, headers } = OAuth2Common.tokenRequest(config, params, value =>
            Buffer.from(value, 'utf-8').toString('base64'),
        );

        const response = await this.executor.execute({
            url: config.tokenUrl,
            method: 'POST',
            headers,
            body,
            verifySSL: true,
        });

        if (!response.success) {
            const detail = OAuth2Tokens.describeTokenFailure(response.data) ?? response.error ?? response.statusText;
            throw new Error(`Token request failed (${response.status}): ${detail}`);
        }

        const payload = typeof response.data === 'string' ? OAuth2Tokens.safeParseJson(response.data) : response.data;
        return OAuth2Common.tokenFromResponse(payload, previous);
    }
    //#endregion

    //#region public
    /**
     * Gets a token for a request, refreshing the previous one when it can and
     * otherwise running the grant's own flow.
     */
    public async obtain(config: ResolvedOAuth2Config, previous?: OAuth2Token, signIn?: OAuth2SignIn): Promise<OAuth2Token> {
        // A refresh avoids re-prompting, so it is worth trying before anything else.
        if (previous?.refreshToken && config.grantType !== OAuth2GrantType.IMPLICIT) {
            try {
                return await this.requestToken(
                    config,
                    OAuth2Common.tokenRequestParams(config, { refreshToken: previous.refreshToken }),
                    previous,
                );
            } catch {
                // A rejected refresh token is expected once it expires or is
                // revoked; fall through and run the grant from the start.
            }
        }

        switch (config.grantType) {
            case OAuth2GrantType.AUTHORIZATION_CODE: {
                const { code, codeVerifier } = await OAuth2Tokens.signIn(config, signIn);
                if (!code) throw new Error('The authorization server did not return a code.');
                return this.requestToken(config, OAuth2Common.tokenRequestParams(config, { code, codeVerifier }), previous);
            }

            case OAuth2GrantType.IMPLICIT: {
                const { token } = await OAuth2Tokens.signIn(config, signIn);
                if (!token) throw new Error('The authorization server did not return a token.');
                return token;
            }

            case OAuth2GrantType.PASSWORD:
            case OAuth2GrantType.CLIENT_CREDENTIALS:
            default:
                return this.requestToken(config, OAuth2Common.tokenRequestParams(config), previous);
        }
    }

    /** Closes the token endpoint connections. */
    public destroy(): void {
        this.executor.destroy();
    }
    //#endregion
}
