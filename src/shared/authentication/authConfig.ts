import { ApiAuthType } from "../models/api/apiAuthType";
import { ValueOrVariable, valueOrVariableFromObject } from "../common/valueOrVariable";
import { OAuth2GrantType, OAuth2ClientAuthentication, OAuth2Token } from "./authCommon";

export interface IAuthConfig {
    type: ApiAuthType;
}

export class NoneAuthConfig implements IAuthConfig {
    type: ApiAuthType = ApiAuthType.NONE;
}

export class InheritAuthConfig implements IAuthConfig {
    type: ApiAuthType = ApiAuthType.INHERIT;
}

export class BasicAuthConfig implements IAuthConfig {
    //#region constructor
    constructor(username?: ValueOrVariable, password?: ValueOrVariable) {
        if (username) this.username = username;
        if (password) this.password = password;
    }
    //#endregion

    //#region public
    type: ApiAuthType = ApiAuthType.BASIC;
    public username: ValueOrVariable = new ValueOrVariable();
    public password: ValueOrVariable = new ValueOrVariable();
    //#endregion
}

export class BearerAuthConfig implements IAuthConfig {
    type: ApiAuthType = ApiAuthType.BEARER;
    public token: ValueOrVariable = new ValueOrVariable();
    constructor(token?: ValueOrVariable) {
        if (token) this.token = token;
    }
}

export class ApiKeyAuthConfig implements IAuthConfig {
    //#region constructor
    constructor(key?: ValueOrVariable, headerName?: ValueOrVariable) {
        if (key) this.key = key;
        if (headerName) this.headerName = headerName;
    }
    //#endregion

    //#region public
    type: ApiAuthType = ApiAuthType.APIKEY;
    public key: ValueOrVariable = new ValueOrVariable();
    public headerName: ValueOrVariable = new ValueOrVariable();
    //#endregion
}

export class NtlmAuthConfig implements IAuthConfig {
    //#region constructor
    constructor(username?: ValueOrVariable, password?: ValueOrVariable, domain?: ValueOrVariable) {
        if (username) this.username = username;
        if (password) this.password = password;
        if (domain) this.domain = domain;
    }
    //#endregion

    //#region public
    type: ApiAuthType = ApiAuthType.NTLM;
    public username: ValueOrVariable = new ValueOrVariable();
    public password: ValueOrVariable = new ValueOrVariable();
    public domain: ValueOrVariable = new ValueOrVariable();
    //#endregion
}

export class OAuth2AuthConfig implements IAuthConfig {
    //#region constructor
    constructor(init?: Partial<OAuth2AuthConfig>) {
        if (init) Object.assign(this, init);
    }
    //#endregion

    //#region public
    type: ApiAuthType = ApiAuthType.OAUTH2;

    public grantType: OAuth2GrantType = OAuth2GrantType.CLIENT_CREDENTIALS;

    /** Authorization endpoint: authorization code and implicit grants. */
    public authorizationUrl: ValueOrVariable = new ValueOrVariable();

    /** Token endpoint: every grant except implicit. */
    public tokenUrl: ValueOrVariable = new ValueOrVariable();

    public redirectUri: ValueOrVariable = new ValueOrVariable('http://localhost:8888/callback', undefined);

    public clientId: ValueOrVariable = new ValueOrVariable();
    public clientSecret: ValueOrVariable = new ValueOrVariable();

    /** Space-delimited scope list. */
    public scope: ValueOrVariable = new ValueOrVariable();

    /** Resource owner credentials: password grant only. */
    public username: ValueOrVariable = new ValueOrVariable();

    public password: ValueOrVariable = new ValueOrVariable();

    public usePkce: boolean = true;

    public clientAuthentication: OAuth2ClientAuthentication = OAuth2ClientAuthentication.HEADER;

    public headerPrefix: string = 'Bearer';

    /** Most recently obtained token, reused until it nears expiry. */
    public token?: OAuth2Token;
    //#endregion        
}


/**
 * Rebuilds the correct `AuthConfig` subclass from its persisted plain-object
 * shape, dispatching on the `type` discriminator.
 *
 * Accepts the legacy misspelled `'NTML'` type value (persisted by older builds)
 * as an alias for NTLM, so existing saved requests don't silently lose their
 * auth configuration after the enum rename.
 */
export function authConfigFromObject(auth: any, fallback: AuthConfig = new NoneAuthConfig()): AuthConfig {
    if (!auth || typeof auth !== 'object') return fallback;

    switch (auth.type) {
        case ApiAuthType.INHERIT:
            return new InheritAuthConfig();
        case ApiAuthType.BASIC:
            return new BasicAuthConfig(
                valueOrVariableFromObject(auth.username),
                valueOrVariableFromObject(auth.password)
            );
        case ApiAuthType.BEARER:
            return new BearerAuthConfig(
                valueOrVariableFromObject(auth.token)
            );
        case ApiAuthType.APIKEY:
            return new ApiKeyAuthConfig(
                valueOrVariableFromObject(auth.key),
                valueOrVariableFromObject(auth.headerName)
            );
        case ApiAuthType.NTLM:
        case 'NTML': // legacy misspelled value from older saved data
            return new NtlmAuthConfig(
                valueOrVariableFromObject(auth.username),
                valueOrVariableFromObject(auth.password),
                valueOrVariableFromObject(auth.domain)
            );
        case ApiAuthType.OAUTH2:
            return new OAuth2AuthConfig({
                grantType: auth.grantType ?? OAuth2GrantType.CLIENT_CREDENTIALS,
                authorizationUrl: valueOrVariableFromObject(auth.authorizationUrl),
                tokenUrl: valueOrVariableFromObject(auth.tokenUrl),
                redirectUri: valueOrVariableFromObject(auth.redirectUri),
                clientId: valueOrVariableFromObject(auth.clientId),
                clientSecret: valueOrVariableFromObject(auth.clientSecret),
                scope: valueOrVariableFromObject(auth.scope),
                username: valueOrVariableFromObject(auth.username),
                password: valueOrVariableFromObject(auth.password),
                usePkce: auth.usePkce ?? true,
                clientAuthentication: auth.clientAuthentication ?? OAuth2ClientAuthentication.HEADER,
                headerPrefix: auth.headerPrefix ?? 'Bearer',
                token: auth.token,
            });
        case ApiAuthType.NONE:
            return new NoneAuthConfig();
        default:
            return fallback;
    }
}

/**
 * Walks an auth chain outward and returns the first configuration that is not
 * deferring to its parent.
 */
export function resolveEffectiveAuth(
    chain: (AuthConfig | undefined)[]
): { auth: AuthConfig; inherited: boolean } {
    for (let i = 0; i < chain.length; i++) {
        const candidate = chain[i];
        if (!candidate) continue;
        if (candidate.type === ApiAuthType.INHERIT) continue;
        return { auth: candidate, inherited: i > 0 };
    }

    // Nothing in the ancestry took a position, so the request is unauthenticated.
    return { auth: new NoneAuthConfig(), inherited: false };
}


export type AuthConfig =
    | InheritAuthConfig
    | NoneAuthConfig
    | BasicAuthConfig
    | BearerAuthConfig
    | ApiKeyAuthConfig
    | NtlmAuthConfig
    | OAuth2AuthConfig;