/**
 * The token-caching half of an {@link OAuth2TokenProvider}, shared by the
 * renderer (which runs grants over IPC) and the main process (which runs them
 * directly, for collection runs).
 *
 * Tokens are cached on the configuration object, and also by the settings
 * they resolve to. A collection run rebuilds its requests from JSON for every
 * entry, so the same OAuth settings arrive as different objects; keying by
 * the resolved settings means they still sign in once, while the same stored
 * configuration under another environment's credentials does not share a
 * token.
 */
import { OAuth2AuthConfig, } from '../authentication/authConfig';
import { OAuth2Token } from '../authentication/authCommon';
import type { VariableScopes } from './variableScopes';
import { OAuth2Common, type OAuth2TokenProvider, type ResolvedOAuth2Config } from './oauth2';

/** JSON with object keys sorted, so equal data gives equal text. */
function stableStringify(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        return `{${Object.keys(record).sort()
            .filter(key => record[key] !== undefined)
            .map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

/**
 * Identifies an OAuth configuration by its stored settings, ignoring the
 * cached token. Used to find the configurations a token belongs to when it is
 * saved; the cache itself keys by the resolved settings.
 */
export function oauthConfigKey(config: OAuth2AuthConfig): string {
    const { token: _token, ...settings } = JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
    return stableStringify(settings);
}

export type ObtainToken = (config: ResolvedOAuth2Config, previous?: OAuth2Token) => Promise<OAuth2Token>;

export class CachingOAuth2Provider implements OAuth2TokenProvider {
    //#region private
    /**
     * In-flight grants by configuration key. Without this, a parallel
     * collection run would open one sign-in window per request.
     */
    private readonly pending = new Map<string, Promise<OAuth2Token>>();

    private readonly tokens = new Map<string, OAuth2Token>();

    private async runGrant(config: OAuth2AuthConfig, resolved: ResolvedOAuth2Config, key: string): Promise<OAuth2Token> {
        const token = await this.obtain(resolved, config.token ?? this.tokens.get(key));
        config.token = token;
        this.tokens.set(key, token);
        this.onTokenUpdated?.(config, token);
        return token;
    }
    //#endregion

    //#region constructor
    /** `onTokenUpdated` lets the host persist the configuration that owns each new token. */
    constructor(
        private readonly obtain: ObtainToken,
        private readonly onTokenUpdated?: (config: OAuth2AuthConfig, token: OAuth2Token) => void,
    ) {}
    //#endregion

    //#region public
    async getAccessToken(config: OAuth2AuthConfig, scopes: VariableScopes): Promise<OAuth2Token> {
        if (OAuth2Common.isTokenUsable(config.token)) return config.token!;

        const resolved = OAuth2Common.resolveConfig(config, value => scopes.resolveValue(value));
        const key = stableStringify(resolved);
        const cached = this.tokens.get(key);
        if (OAuth2Common.isTokenUsable(cached)) {
            config.token = cached;
            return cached!;
        }

        const existing = this.pending.get(key);
        if (existing) {
            const token = await existing;
            config.token = token;
            return token;
        }

        const grant = this.runGrant(config, resolved, key).finally(() => this.pending.delete(key));
        this.pending.set(key, grant);
        return grant;
    }
    //#endregion
}
