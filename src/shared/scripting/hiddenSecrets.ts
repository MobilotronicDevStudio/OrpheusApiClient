/**
 * Hides secrets from scripts the assistant changed and the user hasn't reviewed.
 *
 * Redacting what such a script prints can't work: it can reverse or re-encode
 * a secret and log that. So the script never sees the values. Secret
 * variables and credential headers read as markers, and every known secret is
 * replaced wherever else it appears. The response is redacted as the
 * assistant would see it. The request is still sent with the real values,
 * since only what the script changes is applied.
 */

import { REDACTED, Sanitizer, isSensitiveHeader, isSensitiveName, type SecretValue } from '../assistant/sanitizer';
import type { VariableScopeName } from '../api/variableScopes';
import type { ScriptRequest, ScriptResponse, ScriptVariables, ScriptVariableWrite } from './scriptContext';

export const HIDDEN_SECRETS_NOTE =
    'Secrets are hidden from this script because the assistant changed it. Review the change to run it with them.';

export class HiddenSecrets {
    //#region private
    private readonly sanitizer: Sanitizer;

    private isCredentialHeader(name: string): boolean {
        const lower = name.toLowerCase();
        return isSensitiveHeader(name) || this.credentialHeaders.some(header => header.toLowerCase() === lower);
    }
    //#endregion

    //#region constructor
    constructor(
        secrets: SecretValue[],
        private readonly isSecretVariable: (scope: VariableScopeName, name: string) => boolean = () => false,
        private readonly credentialHeaders: string[] = [],
    ) {
        this.sanitizer = new Sanitizer(secrets);
    }
    //#endregion

    //#region public
    value(value: unknown): unknown {
        if (typeof value === 'string') return this.sanitizer.hideKnownSecrets(value);
        if (Array.isArray(value)) return value.map(item => this.value(item));
        if (value && typeof value === 'object') {
            return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.value(item)]));
        }
        return value;
    }

    variables(variables: ScriptVariables): ScriptVariables {
        const hidden: ScriptVariables = {};
        for (const [scope, values] of Object.entries(variables) as [VariableScopeName, Record<string, unknown>][]) {
            hidden[scope] = Object.fromEntries(Object.entries(values).map(([name, value]) => [
                name,
                this.isSecretVariable(scope, name) || isSensitiveName(name) ? REDACTED : this.value(value),
            ]));
        }
        return hidden;
    }

    headers(headers: Record<string, string>): Record<string, string> {
        return Object.fromEntries(Object.entries(headers).map(([name, value]) => [
            name,
            this.isCredentialHeader(name) ? REDACTED : this.sanitizer.hideKnownSecrets(value),
        ]));
    }

    request(request: ScriptRequest): ScriptRequest {
        return {
            url: this.sanitizer.hideKnownSecrets(request.url),
            method: request.method,
            headers: this.headers(request.headers),
            ...(request.body !== undefined ? { body: this.sanitizer.hideKnownSecrets(request.body) } : {}),
        };
    }

    /**
     * The response as the assistant itself would see it. A credential the
     * response just issued, such as a login's `access_token`, isn't a known
     * secret yet, so values under sensitive keys and secret-shaped strings are
     * hidden too.
     */
    response(response: ScriptResponse): ScriptResponse {
        const headers = Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [
            name,
            this.isCredentialHeader(name) ? REDACTED : this.sanitizer.sanitizeText(value),
        ]));
        return { ...response, data: this.sanitizer.sanitizeJson(response.data), headers };
    }

    /**
     * Splits a script's variable changes into the ones to apply and the names
     * of those left out because they would store a hidden marker in place of a value.
     */
    writes(writes: ScriptVariableWrite[]): { kept: ScriptVariableWrite[]; dropped: string[] } {
        const kept: ScriptVariableWrite[] = [];
        const dropped: string[] = [];
        for (const write of writes) {
            if (write.kind === 'set' && JSON.stringify(write.value ?? null).includes(REDACTED.slice(0, -1))) {
                dropped.push(`${write.scope}.${write.name}`);
            } else {
                kept.push(write);
            }
        }
        return { kept, dropped };
    }
    //#endregion
}
