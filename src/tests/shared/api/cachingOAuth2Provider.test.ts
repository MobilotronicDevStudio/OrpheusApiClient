import { describe, expect, it } from 'vitest';
import { CachingOAuth2Provider, oauthConfigKey } from '@shared/api/cachingOAuth2Provider';
import { OAuth2AuthConfig } from '@shared/authentication/authConfig';
import type { OAuth2Token } from '@shared/authentication/authCommon';
import { ValueOrVariable } from '@shared/common/valueOrVariable';
import { VariableScopes } from '@shared/api/variableScopes';
import { Dictionary } from '@shared/common/dictionary';
import type { ResolvedOAuth2Config } from '@shared/api/oauth2';

function config(clientId = 'app', token?: OAuth2Token): OAuth2AuthConfig {
    const c = new OAuth2AuthConfig();
    c.tokenUrl = new ValueOrVariable('https://auth.example.com/token', undefined);
    c.clientId = new ValueOrVariable(clientId, undefined);
    c.clientSecret = new ValueOrVariable('s3cret', undefined);
    if (token) c.token = token;
    return c;
}

function scopesWith(env: Record<string, unknown> = {}): VariableScopes {
    const d = new Dictionary<string, any>();
    d.items = { ...env };
    return new VariableScopes({ environment: d });
}

function provider() {
    const grants: { config: ResolvedOAuth2Config; previous?: OAuth2Token }[] = [];
    const updates: OAuth2Token[] = [];
    let n = 0;
    const p = new CachingOAuth2Provider(async (resolved, previous) => {
        grants.push({ config: resolved, previous });
        await new Promise(r => setTimeout(r, 5));
        return { accessToken: `token-${++n}`, tokenType: 'Bearer', expiresAt: Date.now() + 3_600_000 } as OAuth2Token;
    }, (_config, token) => updates.push(token));
    return { p, grants, updates };
}

describe('CachingOAuth2Provider', () => {
    it('reuses a usable token already on the configuration', async () => {
        const { p, grants } = provider();
        const cached = { accessToken: 'cached', tokenType: 'Bearer', expiresAt: Date.now() + 3_600_000 } as OAuth2Token;
        expect((await p.getAccessToken(config('app', cached), scopesWith())).accessToken).toBe('cached');
        expect(grants).toHaveLength(0);
    });

    it('signs in once for equal settings arriving as different objects', async () => {
        // A collection run rebuilds every request from JSON.
        const { p, grants, updates } = provider();
        const first = await p.getAccessToken(config(), scopesWith());
        const second = config();
        const again = await p.getAccessToken(second, scopesWith());
        expect(grants).toHaveLength(1);
        expect(again.accessToken).toBe(first.accessToken);
        expect(second.token?.accessToken).toBe(first.accessToken);
        expect(updates).toHaveLength(1);
    });

    it('shares one grant between concurrent requests', async () => {
        const { p, grants } = provider();
        const tokens = await Promise.all([1, 2, 3].map(() => p.getAccessToken(config(), scopesWith())));
        expect(grants).toHaveLength(1);
        expect(new Set(tokens.map(t => t.accessToken)).size).toBe(1);
    });

    it('does not share a token between different resolved credentials', async () => {
        const { p, grants } = provider();
        const templated = () => {
            const c = config();
            c.clientId = new ValueOrVariable(undefined, 'clientId');
            return c;
        };
        const a = await p.getAccessToken(templated(), scopesWith({ clientId: 'dev-app' }));
        const b = await p.getAccessToken(templated(), scopesWith({ clientId: 'prod-app' }));
        expect(grants.map(g => g.config.clientId)).toEqual(['dev-app', 'prod-app']);
        expect(a.accessToken).not.toBe(b.accessToken);
    });

    it('passes the expired token along, so its refresh token can be used', async () => {
        const { p, grants } = provider();
        const expired = { accessToken: 'old', refreshToken: 'r1', tokenType: 'Bearer', expiresAt: Date.now() - 1000 } as OAuth2Token;
        await p.getAccessToken(config('app', expired), scopesWith());
        expect(grants[0].previous?.refreshToken).toBe('r1');
    });
});

describe('oauthConfigKey', () => {
    it('ignores the cached token', () => {
        const withToken = config('app', { accessToken: 'x', tokenType: 'Bearer' } as OAuth2Token);
        expect(oauthConfigKey(withToken)).toBe(oauthConfigKey(config('app')));
    });

    it('does not depend on property order', () => {
        // A configuration edited in the UI and one loaded from disk may list
        // their fields in a different order.
        const a = config();
        const reordered = Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(a))).reverse()) as unknown as OAuth2AuthConfig;
        expect(oauthConfigKey(reordered)).toBe(oauthConfigKey(a));
    });

    it('differs when the settings differ', () => {
        expect(oauthConfigKey(config('one'))).not.toBe(oauthConfigKey(config('two')));
    });
});
