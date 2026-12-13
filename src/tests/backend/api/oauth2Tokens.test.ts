import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OAuth2Tokens } from '@/backend/api/oauth2Tokens';
import type { ResolvedOAuth2Config } from '@shared/api/oauth2';
import { OAuth2ClientAuthentication, OAuth2GrantType } from '@shared/authentication/authCommon';

describe('OAuth 2.0 tokens without a window', () => {
    const received: string[] = [];
    let server: http.Server;
    let tokenUrl: string;

    beforeAll(async () => {
        server = http.createServer((req, res) => {
            let body = '';
            req.on('data', chunk => (body += chunk));
            req.on('end', () => {
                received.push(body);
                res.setHeader('content-type', 'application/json');
                res.end(JSON.stringify({ access_token: 'abc', token_type: 'Bearer', expires_in: 60 }));
            });
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        tokenUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/token`;
    });
    afterAll(() => {
        server.close();
    });

    const config = (grantType: OAuth2GrantType): ResolvedOAuth2Config => ({
        grantType,
        authorizationUrl: 'https://auth.test/authorize',
        tokenUrl,
        redirectUri: 'http://localhost/callback',
        clientId: 'cli',
        clientSecret: 'secret',
        scope: 'read',
        username: '',
        password: '',
        usePkce: false,
        clientAuthentication: OAuth2ClientAuthentication.BODY,
    } as ResolvedOAuth2Config);

    it('gets a client credentials token from the token endpoint', async () => {
        const token = await new OAuth2Tokens().obtain(config(OAuth2GrantType.CLIENT_CREDENTIALS));
        expect(token.accessToken).toBe('abc');
        expect(received.at(-1)).toContain('grant_type=client_credentials');
    });

    it('explains that an authorization code grant needs a sign-in', async () => {
        await expect(new OAuth2Tokens().obtain(config(OAuth2GrantType.AUTHORIZATION_CODE)))
            .rejects.toThrow("The OAuth 2.0 authorization code grant needs a browser sign-in, which isn't available here.");
    });

    it('uses the sign-in it is given', async () => {
        const token = await new OAuth2Tokens().obtain(config(OAuth2GrantType.AUTHORIZATION_CODE), undefined, { signIn: async () => ({ code: 'xyz' }) });
        expect(token.accessToken).toBe('abc');
        expect(received.at(-1)).toContain('code=xyz');
    });
});
