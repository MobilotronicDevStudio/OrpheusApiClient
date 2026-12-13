/**
 * Every secret the app state holds, collected so the assistant's output can
 * be cleaned of them: secret and sensitively named variables at every
 * level, auth credentials, credential headers, OAuth tokens and cookies.
 */

import type { ApiCollectionFolder } from '../models/api/apiCollection';
import type { ApiRequest } from '../models/api/apiRequest';
import type { AuthConfig } from '../authentication/authConfig';
import type { ValueOrVariable } from '../common/valueOrVariable';
import { isSensitiveName, secretsFromVariables, type SecretValue } from './sanitizer';
import type { BridgeStateSource } from './rendererStateBridge';

function secretsFromAuth(auth: AuthConfig | undefined, owner: string): SecretValue[] {
    if (!auth) return [];
    const record = auth as unknown as Record<string, unknown>;
    const found: SecretValue[] = [];

    const literal = (field: string) => {
        const holder = record[field] as ValueOrVariable | undefined;
        const value = holder?.value;
        if (typeof value === 'string' && value) found.push({ name: `${owner}.auth.${field}`, value });
    };

    for (const field of ['password', 'token', 'key', 'clientSecret']) literal(field);

    // A cached OAuth token sits on the config next to the settings that got it.
    const token = record.token as { accessToken?: unknown; refreshToken?: unknown } | undefined;
    if (token && typeof token === 'object' && !('value' in token)) {
        if (typeof token.accessToken === 'string') found.push({ name: `${owner}.auth.accessToken`, value: token.accessToken });
        if (typeof token.refreshToken === 'string') found.push({ name: `${owner}.auth.refreshToken`, value: token.refreshToken });
    }

    return found;
}

function secretsFromRequest(request: ApiRequest, owner: string): SecretValue[] {
    const found = secretsFromAuth(request.Auth, owner);

    const byName = (source: { forEach(cb: (key: string, value: unknown) => void): void }, kind: string) => {
        source.forEach((key, value) => {
            if (isSensitiveName(key) && typeof value === 'string' && value) {
                found.push({ name: `${owner}.${kind}.${key}`, value });
            }
        });
    };
    byName(request.Headers, 'header');
    byName(request.QueryParams, 'query');

    found.push(...secretsFromVariables(
        request.Variables.entries().map(([name, value]) => ({ name, value })),
    ));

    return found;
}

function secretsFromFolder(folder: ApiCollectionFolder, owner: string): SecretValue[] {
    const path = `${owner}/${folder.Name}`;
    return [
        ...secretsFromAuth(folder.Auth, path),
        ...folder.Requests.flatMap(request => secretsFromRequest(request, `${path}/${request.Name}`)),
        ...folder.Folders.flatMap(child => secretsFromFolder(child, path)),
    ];
}

/**
 * Every secret value the app currently holds.
 *
 * Deliberately broad: all environments (a run may use any of them), globals,
 * every collection's variables and auth at each level, sensitive headers and
 * query params, and the cookie jar. Missing one would leak it; including an
 * extra only costs a redaction.
 */
export function collectAppSecrets(source: BridgeStateSource): SecretValue[] {
    const found: SecretValue[] = [];

    for (const env of source.environments()) {
        found.push(...secretsFromVariables(
            env.Variables.entries().map(([name, value]) => ({ name, value, secret: env.isSecret(name) })),
        ));
    }

    const globals = source.globals();
    found.push(...secretsFromVariables(
        globals.Variables.entries().map(([name, value]) => ({ name, value, secret: globals.isSecret(name) })),
    ));

    for (const collection of source.collections()) {
        found.push(...secretsFromVariables(
            collection.Variables.entries().map(([name, value]) => ({ name, value, secret: collection.isSecret(name) })),
        ));
        found.push(...secretsFromAuth(collection.Auth, collection.Name));
        for (const request of collection.Requests) {
            found.push(...secretsFromRequest(request, `${collection.Name}/${request.Name}`));
        }
        for (const folder of collection.Folders) {
            found.push(...secretsFromFolder(folder, collection.Name));
        }
        // Plans hold variables and data rows a run sends, but no secret flags: names decide.
        for (const plan of collection.ExecutionPlans) {
            found.push(...secretsFromVariables(plan.Variables.entries().map(([name, value]) => ({ name, value }))));
            for (const row of plan.DataRows) {
                found.push(...secretsFromVariables(Object.entries(row).map(([name, value]) => ({ name, value }))));
            }
        }
    }

    for (const cookie of source.cookieJar().all()) {
        if (cookie.value) found.push({ name: `cookie:${cookie.name}`, value: cookie.value });
    }

    return found;
}
