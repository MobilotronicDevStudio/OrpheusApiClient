import type { ApiRequest } from '../models/api/apiRequest';
import { ApiRequestCommon } from '../models/api/apiRequestCommon';
import { VARIABLE_PATTERN, type VariableScopeName } from './variableScopes';

export interface VariableWrite {
    name: string;
    scope: VariableScopeName;
}

/** The variables one request reads and the ones its scripts set. */
export interface RequestFlow {
    /** Placeholders in what is sent, and variables its scripts read by name. */
    uses: string[];
    sets: VariableWrite[];
    /** True when a script reads or sets a variable whose name is computed, so the lists may be incomplete. */
    dynamic: boolean;
}

const SCOPE_OF_API: Record<string, VariableScopeName> = {
    variables: 'request',
    planVariables: 'plan',
    environment: 'environment',
    collectionVariables: 'collection',
    globals: 'globals',
};

const SCOPE_CALL = /orpheus\.(variables|planVariables|environment|collectionVariables|globals)\.(get|has|set|unset)\(\s*(?:(['"`])([^'"`]+?)\3)?/g;
const RESOLVE_CALL = /orpheus\.resolve\(\s*(?:(['"`])([^'"`]+?)\1)?/g;
/** A `variableName` reference in a saved auth config. */
const AUTH_VARIABLE = /"variableName"\s*:\s*"([^"]+)"/g;

/**
 * Works out which variables requests pass between them: what each one reads,
 * from its placeholders and scripts, and what its scripts set.
 */
export class VariableFlow {
    //#region private
    private static placeholders(text: string, into: Set<string>): void {
        for (const match of text.matchAll(VARIABLE_PATTERN)) into.add(match[1].trim());
    }

    /** Everything that goes out with the request, as text: URL, query, headers, auth and the selected body. */
    private static sentText(request: ApiRequest): string {
        const body = ApiRequestCommon.selectedBody(request);
        return [
            request.URL,
            JSON.stringify(request.QueryParams?.items ?? {}),
            JSON.stringify(request.Headers?.items ?? {}),
            JSON.stringify(request.Auth ?? {}),
            body ? JSON.stringify(body) : '',
        ].join('\n');
    }
    //#endregion

    //#region public
    public static of(request: ApiRequest): RequestFlow {
        const uses = new Set<string>();
        const sets: VariableWrite[] = [];
        let dynamic = false;

        const sent = VariableFlow.sentText(request);
        VariableFlow.placeholders(sent, uses);
        for (const match of sent.matchAll(AUTH_VARIABLE)) uses.add(match[1]);

        const { preRequestScript = '', postRequestScript = '' } = request.RequestScript ?? {};
        for (const [index, script] of [preRequestScript, postRequestScript].entries()) {
            VariableFlow.placeholders(script, uses);
            for (const match of script.matchAll(SCOPE_CALL)) {
                const [, api, method, , name] = match;
                if (!name) {
                    dynamic = true;
                    continue;
                }
                if (method === 'set') {
                    if (!sets.some(write => write.name === name && write.scope === SCOPE_OF_API[api])) sets.push({ name, scope: SCOPE_OF_API[api] });
                } else if (method !== 'unset' && !(index === 1 && sets.some(write => write.name === name))) {
                    uses.add(name);
                }
            }
            for (const match of script.matchAll(RESOLVE_CALL)) {
                if (match[2]) uses.add(match[2]);
                else dynamic = true;
            }
        }
        return { uses: [...uses], sets, dynamic };
    }

    /** The requests whose scripts set the variable. */
    public static producersOf(requests: ApiRequest[], name: string): ApiRequest[] {
        return requests.filter(request => VariableFlow.of(request).sets.some(write => write.name === name));
    }
    //#endregion
}
