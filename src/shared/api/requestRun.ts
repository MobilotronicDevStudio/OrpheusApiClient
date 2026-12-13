import { ApiRequest } from "../models/api/apiRequest";
import { ApiAuthType } from "../models/api/apiAuthType";
import { ApiEnvironment } from "../models/api/apiEnvironment";
import {
    AuthConfig,
    BasicAuthConfig,
    BearerAuthConfig,
    ApiKeyAuthConfig,
} from "../authentication/authConfig";
import { ValueOrVariable } from "../common/valueOrVariable";
import { ResolvedApiRequest } from "../types/resolvedApiRequest";
import { applyScriptChanges, runPreRequestScript, runTestScript } from "../scripting/requestScripts";
import type { ScriptExecutor, ScriptResult } from "../scripting/scriptContext";
import { HiddenSecrets } from "../scripting/hiddenSecrets";
import { isSensitiveHeader, secretsFromVariables, type SecretValue } from "../assistant/sanitizer";
import type { RequestExecutor } from "./requestExecutor";
import type { VariableScopes } from "./variableScopes";
import { RequestResolver, applyJarCookies } from "./requestResolver";
import type { ApiResponse, OutgoingRequest, RunOptions } from "./apiRequestRunner";

export interface RequestRunOptions {
    request: ApiRequest;
    environment?: ApiEnvironment;
    options?: RunOptions;
    scopes: VariableScopes;
    /** The auth in effect, after inheritance. */
    auth: AuthConfig;
    executor: RequestExecutor;
    scripts: ScriptExecutor;
}

/**
 * One send of one request: resolve it, run its pre-request script, check it,
 * send it, run its test script.
 */
export class RequestRun<T = any> {
    //#region private
    private readonly request: ApiRequest;
    private readonly environment: ApiEnvironment | undefined;
    private readonly options: RunOptions | undefined;
    private readonly scopes: VariableScopes;
    private readonly auth: AuthConfig;
    private readonly executor: RequestExecutor;
    private readonly scripts: ScriptExecutor;
    private resolver!: RequestResolver;
    private resolved!: ResolvedApiRequest;
    private preRequestScriptResult: ScriptResult | undefined;

    private initialize(): void {
        this.resolver = new RequestResolver({
            request: this.request,
            scopes: this.scopes,
            auth: this.auth,
            oauth: this.options?.oauth,
        });
    }

    private async runPreRequestScript(): Promise<ApiResponse<T> | null> {
        const script = this.request.RequestScript.preRequestScript;
        if (!script?.trim()) return null;

        // The script sees the request as resolved so far, and may change it.
        const before = { ...this.outgoing(), headers: { ...this.resolved.headers } };
        const scriptRequest = { ...before, headers: { ...before.headers } };
        const writesBefore = this.scopes.writeCount;

        this.preRequestScriptResult = await runPreRequestScript(script, scriptRequest, this.scopes, this.scripts, this.hiddenSecrets());
        if (!this.preRequestScriptResult.success) {
            return this.failure('Pre-Request Script Failed', this.preRequestScriptResult.error);
        }

        // A script that set a variable expects {{placeholders}} to use the
        // new value in this request too, so the request is resolved again.
        // Whatever the script changed directly on orpheus.request still wins.
        if (this.scopes.writeCount !== writesBefore) {
            this.resolved = await this.resolver.resolve();
        }
        applyScriptChanges(this.resolved, before, scriptRequest);
        return null;
    }

    private prepareToSend(): void {
        if (this.options?.requestId) this.resolved.requestId = this.options.requestId;
        // Cookies are attached last so a pre-request script can influence the
        // URL (and therefore which cookies apply) before the jar is consulted.
        applyJarCookies(this.resolved, this.options?.cookieJar);
    }

    /** Shows the request, exactly as it will be sent, to the caller's check. */
    private async checkBeforeSend(): Promise<ApiResponse<T> | null> {
        const beforeSend = this.options?.beforeSend;
        if (!beforeSend) return null;

        const reason = await beforeSend(this.outgoing());
        // The check saw only this URL, so a redirect elsewhere comes back unfollowed.
        this.resolved.sameOriginRedirectsOnly = true;
        return reason ? this.failure('Blocked by Orpheus', reason, { blocked: true }) : null;
    }

    private async send(): Promise<ApiResponse<T>> {
        const response = await this.executor.execute<T>(this.resolved);
        response.preRequestScriptResult = this.preRequestScriptResult;
        response.resolvedRequest = this.outgoing();
        this.options?.cookieJar?.storeFromResponse(this.resolved.url, response.cookies ?? []);
        return response;
    }

    private async runTestScript(response: ApiResponse<T>): Promise<void> {
        const script = this.request.RequestScript.postRequestScript;
        if (!script?.trim()) return;

        response.testScriptResult = await runTestScript(
            script,
            this.outgoing(),
            {
                status: response.status,
                statusText: response.statusText,
                data: response.data,
                headers: response.headers,
                durationMs: response.durationMs,
            },
            this.scopes,
            this.scripts,
            this.hiddenSecrets(),
        );

        // A request that came back 2xx but failed its assertions is not a
        // success: the collection runner and the UI both key off this.
        if (!response.testScriptResult.success) response.success = false;
    }

    /** Records what scripts wrote, so the caller can save exactly that. */
    private withScopeChanges(response: ApiResponse<T>): ApiResponse<T> {
        response.dirtyScopes = this.scopes.dirtyScopes();
        const secrets = this.scopes.secretsMarked();
        if (Object.keys(secrets).length) response.secretVariables = secrets;
        return response;
    }

    private failure(statusText: string, error: string | undefined, extra: Partial<ApiResponse<T>> = {}): ApiResponse<T> {
        return this.withScopeChanges({
            success: false,
            status: 0,
            statusText,
            headers: {},
            error,
            ...extra,
            preRequestScriptResult: this.preRequestScriptResult,
        });
    }

    private outgoing(): OutgoingRequest {
        return { url: this.resolved.url, method: this.resolved.method, headers: this.resolved.headers, body: this.resolved.body };
    }

    //#region hidden secrets
    /**
     * What to hide from the request's scripts while the assistant's change to
     * it is unreviewed: secret and sensitive variables, credential headers and
     * auth values.
     */
    private hiddenSecrets(): HiddenSecrets | undefined {
        if (!this.request.AssistantEdited) return undefined;

        const credentialHeaders = this.credentialHeaderNames();
        const secrets: SecretValue[] = [
            ...(this.options?.secrets ?? []),
            ...this.variableSecrets(),
            ...this.headerSecrets(credentialHeaders),
            ...this.authSecrets(),
        ];
        return new HiddenSecrets(secrets, this.isSecretVariable, credentialHeaders);
    }

    private readonly isSecretVariable = (scope: string, name: string): boolean => {
        if (scope === 'environment') return !!this.environment?.isSecret(name);
        if (scope === 'collection') return !!this.options?.collection?.isSecret(name);
        return false;
    };

    private variableSecrets(): SecretValue[] {
        return Object.entries(this.scopes.snapshot()).flatMap(([scope, values]) =>
            secretsFromVariables(Object.entries(values ?? {}).map(([name, value]) =>
                ({ name, value, secret: this.isSecretVariable(scope, name) }))));
    }

    /** Headers that carry credentials besides the sensitively named ones: a configured API key header. */
    private credentialHeaderNames(): string[] {
        return this.auth.type === ApiAuthType.APIKEY
            ? [this.scopes.resolveValue((this.auth as ApiKeyAuthConfig).headerName)]
            : [];
    }

    /** Each credential header's value, and the credentials after a scheme such as "Bearer". */
    private headerSecrets(credentialHeaders: string[]): SecretValue[] {
        const secrets: SecretValue[] = [];
        for (const [name, value] of Object.entries(this.resolved.headers)) {
            const isCredential = isSensitiveHeader(name)
                || credentialHeaders.some(header => header.toLowerCase() === name.toLowerCase());
            if (!isCredential) continue;
            secrets.push({ name, value });
            const credentials = /^[A-Za-z]+ (.+)$/.exec(value)?.[1];
            if (credentials) secrets.push({ name, value: credentials });
        }
        return secrets;
    }

    private authSecrets(): SecretValue[] {
        const values: [string, ValueOrVariable | undefined][] =
            this.auth.type === ApiAuthType.BASIC ? [['password', (this.auth as BasicAuthConfig).password]]
            : this.auth.type === ApiAuthType.BEARER ? [['token', (this.auth as BearerAuthConfig).token]]
            : this.auth.type === ApiAuthType.APIKEY ? [['apiKey', (this.auth as ApiKeyAuthConfig).key]]
            : [];
        const secrets = values.flatMap(([name, value]) => (value ? [{ name, value: this.scopes.resolveValue(value) }] : []));
        if (this.resolved.ntlm?.password) secrets.push({ name: 'password', value: this.resolved.ntlm.password });
        return secrets;
    }
    //#endregion
    //#endregion

    //#region constructor
    constructor(options: RequestRunOptions) {
        this.request = options.request;
        this.environment = options.environment;
        this.options = options.options;
        this.scopes = options.scopes;
        this.auth = options.auth;
        this.executor = options.executor;
        this.scripts = options.scripts;
        this.initialize();
    }
    //#endregion

    //#region public
    public async execute(): Promise<ApiResponse<T>> {
        this.resolved = await this.resolver.resolve();

        const scriptFailure = await this.runPreRequestScript();
        if (scriptFailure) return scriptFailure;

        this.prepareToSend();
        const blocked = await this.checkBeforeSend();
        if (blocked) return blocked;

        const response = await this.send();
        await this.runTestScript(response);
        return this.withScopeChanges(response);
    }
    //#endregion
}
