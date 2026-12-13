import { ApiRequest } from "../models/api/apiRequest";
import { AuthConfig, resolveEffectiveAuth } from "../authentication/authConfig";
import { ApiEnvironment } from "../models/api/apiEnvironment";
import { ApiCollection, ApiCollectionFolder } from "../models/api/apiCollection";
import { Dictionary } from "../common/dictionary";
import { ResolvedApiRequest } from "../types/resolvedApiRequest";
import type { ScriptExecutor, ScriptResult } from "../scripting/scriptContext";
import type { SecretValue } from "../assistant/sanitizer";
import type { RequestExecutor } from "./requestExecutor";
import { VariableScopes } from "./variableScopes";
import type { OAuth2TokenProvider } from "./oauth2";
import type { CookieJar } from "./cookieJar";
import { ErrorCommon } from "../common/errorCommon";
import { RequestResolver, applyJarCookies } from "./requestResolver";
import { RequestRun } from "./requestRun";

export interface ParsedCookie {
    name: string;
    value: string;
    domain?: string;
    path?: string;
    expires?: string;
    /**
     * Lifetime in seconds from receipt, when the server sent `Max-Age`.
     *
     * Takes precedence over {@link expires} per RFC 6265, and a value of zero
     * or less means the cookie is already expired.
     */
    maxAgeSeconds?: number;
    httpOnly: boolean;
    secure: boolean;
    sameSite?: string;
    /**
     * URL of the response that set the cookie, when it was a redirect hop
     * rather than the request URL. Domain and path default from it.
     */
    sourceUrl?: string;
}

export interface ResponseTimingMs {
    dns?: number;
    tcp?: number;
    tls?: number;
    /** Time to first byte (from connection ready to first response header byte) */
    ttfb?: number;
    transfer?: number;
    /** Total elapsed time from request start to last byte */
    total: number;
    /**
     * True when the request went out over an already-open keep-alive socket.
     *
     * The connection phases genuinely did not happen, so `dns`, `tcp`, and `tls`
     * are absent rather than zero. This flag is what lets the UI say "reused"
     * instead of leaving the reader to guess why those phases vanished.
     */
    connectionReused?: boolean;
}

export interface ApiResponse<T = any> {
    success: boolean;
    status: number;
    statusText: string;
    data?: T;
    headers: Record<string, string>;
    error?: string;
    durationMs?: number;
    preRequestScriptResult?: ScriptResult;
    testScriptResult?: ScriptResult;
    timingMs?: ResponseTimingMs;
    bodySizeBytes?: number;
    /**
     * True when `data` is a base64-encoded string rather than UTF-8 text or
     * parsed JSON: set for images and any other non-text-like content type.
     * See {@link decodeResponseBody} in `responseBodyEncoding.ts`.
     */
    bodyIsBase64?: boolean;
    cookies?: ParsedCookie[];
    canceled?: boolean;
    timedOut?: boolean;
    redirectChain?: string[];
    /** True when {@link RunOptions.beforeSend} stopped the request before it was sent. */
    blocked?: boolean;
    /**
     * Variable scopes a script wrote to during this run.
     *
     * The renderer uses this to persist only what actually changed, instead of
     * rewriting every environment and the globals file after each request.
     */
    dirtyScopes?: string[];
    /**
     * Variables a script marked secret with `set(name, value, { secret: true })`,
     * per scope. The owner of each scope records the flag when it saves.
     */
    secretVariables?: Partial<Record<string, string[]>>;
    resolvedRequest?: {
        url: string;
        method: string;
        headers: Record<string, string>;
        body?: string;
    };
}

export interface RunOptions {
    /** Correlation id that lets the caller cancel this request mid-flight. */
    requestId?: string;
    /**
     * Collection the request belongs to.
     *
     * Supplies collection-scoped variables and the outermost link in the auth
     * inheritance chain.
     */
    collection?: ApiCollection;
    /**
     * Folder ancestry from the collection root down to the request's parent.
     *
     * Walked in reverse when resolving inherited auth, so the nearest folder
     * wins over one further out.
     */
    folderPath?: ApiCollectionFolder[];
    /** Application-wide variable store, lowest precedence in resolution. */
    globals?: Dictionary<string, any>;
    /** The variables of the execution plan being run: above the environment, below the request. */
    planVariables?: Dictionary<string, any>;
    /** Obtains and refreshes OAuth 2.0 tokens. Required for OAuth-authed requests. */
    oauth?: OAuth2TokenProvider;
    cookieJar?: CookieJar;
    /**
     * Inspects the request exactly as it will be sent: after variables, auth,
     * the pre-request script and cookies. Returning a reason blocks the send.
     * The egress guard uses it to keep assistant-influenced traffic to origins
     * the user has used or approved.
     */
    beforeSend?: (request: OutgoingRequest) => Promise<string | void> | string | void;
    /**
     * Secrets to hide from the request's scripts while the assistant's change
     * to it is unreviewed, besides the ones the runner finds itself.
     */
    secrets?: SecretValue[];
}

export interface OutgoingRequest {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
}

/**
 * Sends requests: resolves variables and auth, runs the scripts, and hands
 * the result to a {@link RequestExecutor}. Each send is a {@link RequestRun}.
 */
export class ApiRequestRunner {
    //#region private
    private readonly executor: RequestExecutor;
    private readonly scripts: ScriptExecutor;

    /** The auth in effect: the request's own, else the nearest folder's, else the collection's. */
    private effectiveAuth(request: ApiRequest, options?: RunOptions): AuthConfig {
        return resolveEffectiveAuth([
            request.Auth,
            // Nearest folder first, so an inner folder beats an outer one.
            ...[...(options?.folderPath ?? [])].reverse().map(folder => folder.Auth),
            options?.collection?.Auth,
        ]).auth;
    }
    //#endregion

    //#region constructor
    constructor(executor: RequestExecutor, scripts: ScriptExecutor) {
        this.executor = executor;
        this.scripts = scripts;
    }
    //#endregion

    //#region public
    public async run<T = any>(request: ApiRequest, environment?: ApiEnvironment, options?: RunOptions): Promise<ApiResponse<T>> {
        try {
            const run = new RequestRun<T>({
                request,
                environment,
                options,
                scopes: buildScopes(request, environment, options),
                auth: this.effectiveAuth(request, options),
                executor: this.executor,
                scripts: this.scripts,
            });
            return await run.execute();
        } catch (error) {
            return {
                success: false,
                status: 0,
                statusText: 'Request Failed',
                headers: {},
                error: ErrorCommon.messageOf(error, 'Unknown error occurred')
            };
        }
    }

    /**
     * Resolves a request exactly as {@link run} would, without sending it.
     *
     * Used by code generation, so the snippet reflects the real request:
     * variables substituted, inherited auth applied, an OAuth token obtained if
     * the configuration calls for one.
     */
    public async resolveForPreview(
        request: ApiRequest,
        environment?: ApiEnvironment,
        options?: RunOptions,
    ): Promise<ResolvedApiRequest> {
        const resolver = new RequestResolver({
            request,
            scopes: buildScopes(request, environment, options),
            auth: this.effectiveAuth(request, options),
            oauth: options?.oauth,
        });
        const resolved = await resolver.resolve();
        applyJarCookies(resolved, options?.cookieJar);
        return resolved;
    }
    //#endregion
}

export function buildScopes(
    request: ApiRequest,
    environment?: ApiEnvironment,
    options?: RunOptions,
): VariableScopes {
    return new VariableScopes({
        request: request.Variables,
        plan: options?.planVariables,
        environment: environment?.Variables,
        collection: options?.collection?.Variables,
        globals: options?.globals,
    });
}
