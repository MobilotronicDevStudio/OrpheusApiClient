export enum OAuth2GrantType {
    /** Browser redirect, optionally hardened with PKCE. */
    AUTHORIZATION_CODE = 'authorization_code',
    /** Machine-to-machine, no user present. */
    CLIENT_CREDENTIALS = 'client_credentials',
    /** Legacy username/password grant. */
    PASSWORD = 'password',
    /** Browser-side token retrieval; deprecated but still encountered. */
    IMPLICIT = 'implicit'    
}

export enum OAuth2ClientAuthentication {
    /** `Authorization: Basic base64(id:secret)`: the spec's preferred form. */
    HEADER = 'header',
    BODY = 'body'
}


export interface OAuth2Token {
    accessToken: string;
    /** Token type reported by the server; almost always `Bearer`. */
    tokenType: string;
    /** Present when the server issued one; enables silent renewal. */
    refreshToken?: string;
    /** Absolute expiry as epoch milliseconds, when the server reported one. */
    expiresAt?: number;
    /** Scopes the server actually granted, which may be narrower than requested. */
    scope?: string;
}
