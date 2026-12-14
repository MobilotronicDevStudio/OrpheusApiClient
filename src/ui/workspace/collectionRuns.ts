import { CookieJar } from '@shared/api/cookieJar';
import { oauthConfigKey } from '@shared/api/cachingOAuth2Provider';
import { originOf } from '@shared/assistant/egressGuard';
import type { SecretValue } from '@shared/assistant/sanitizer';
import { OAuth2AuthConfig } from '@shared/authentication/authConfig';
import type { DataRow } from '@shared/importExport/dataFile';
import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import { ApiGlobals } from '@shared/models/api/apiGlobals';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import { CollectionTreeCommon, type TreeContainer } from '@shared/models/api/collectionTreeCommon';
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon';
import { IpcChannel } from '@shared/types/ipc';
import { iterationCount, type CollectionRunMode, type CollectionRunResult, type PlanRunSelection } from '@shared/types/collectionRunTypes';
import type { CollectionFiles, CollectionStore } from './collectionStore';
import type { EgressCheck } from './egressCheck';
import type { WorkspaceSession } from './workspaceSession';

export interface CollectionRunRequest {
    mode: CollectionRunMode;
    environment: ApiEnvironment | null;
    iterations: number;
    dataRows: DataRow[];
    stopOnFirstFailure: boolean;
    /** Folder names from the root, to run one folder. */
    folderPath?: string[];
    concurrency?: number;
    delayMs?: number;
    /** Runs the plan's steps instead; {@link folderPath} is then ignored. */
    plan?: PlanRunSelection;
    /** Tags the run's progress, so a view can tell its own run from another one. */
    runId?: string;
}

export interface RunEgress {
    allowedOrigins: string[];
    secrets: SecretValue[];
}

export interface CollectionRunsOptions {
    files: CollectionFiles;
    store: CollectionStore;
    session: WorkspaceSession;
    egress: EgressCheck;
    /** Whether the assistant changed something the user hasn't reviewed, so the run's hosts are checked. */
    assistantHasInfluence: () => boolean;
    appSecrets: () => SecretValue[];
    /** The requests a run of this folder (or the whole collection) sends; throws for an unknown folder. */
    requestsUnder: (collection: ApiCollection, folderPath?: string[]) => ApiRequest[];
    destinationOf: (request: ApiRequest, collection: ApiCollection, environment: ApiEnvironment | null) => string;
    approveHosts: (collection: ApiCollection, hosts: string[]) => Promise<boolean>;
    persistEnvironment: (environment: ApiEnvironment) => Promise<unknown> | undefined;
}

/**
 * Runs collections in the main process for the runner dialog and the
 * assistant, so both behave identically, and adopts what a run changed:
 * the cookie jar, the variables its scripts wrote, the OAuth tokens it got.
 */
export class CollectionRuns {
    //#region private
    private readonly options: CollectionRunsOptions;
    /** The latest run of each collection this session, whoever started it. */
    private readonly lastRuns = new Map<string, CollectionRunResult>();

    /**
     * While the assistant has influence, the hosts the run may reach. The run
     * happens in the main process, which can't ask mid-run, so new hosts the
     * requests point at are approved up front; a script that sends somewhere
     * else during the run is blocked.
     */
    private requestsOf(collection: ApiCollection, request: CollectionRunRequest): ApiRequest[] {
        return request.plan
            ? ExecutionPlanCommon.requestsOf(collection, request.plan.steps)
            : this.options.requestsUnder(collection, request.folderPath);
    }

    private async egressFor(collection: ApiCollection, requests: ApiRequest[], environment: ApiEnvironment | null): Promise<RunEgress> {
        const { egress } = this.options;
        const unknown = [...new Set(requests
            .map(r => originOf(this.options.destinationOf(r, collection, environment)))
            .filter((origin): origin is string => !!origin && !egress.knownOrigins.has(origin)))];
        if (unknown.length && await this.options.approveHosts(collection, unknown)) egress.remember(unknown);
        return { allowedOrigins: [...egress.knownOrigins], secrets: this.options.appSecrets() };
    }

    /**
     * Sends the run to the main process. Everything goes as plain objects:
     * Electron's structured clone cannot serialize class instances.
     */
    private async runInMainProcess(collection: ApiCollection, request: CollectionRunRequest, egress: RunEgress | undefined): Promise<CollectionRunResult> {
        const { session } = this.options;
        return await this.options.files.invoke(
            IpcChannel.RUN_COLLECTION,
            JSON.parse(collection.toJSONString()),
            CollectionRuns.plainEnvironment(request.environment),
            {
                mode: request.mode,
                iterations: request.iterations,
                dataRows: JSON.parse(JSON.stringify(request.dataRows)),
                stopOnFirstFailure: request.stopOnFirstFailure,
                folderPath: request.folderPath ? [...request.folderPath] : undefined,
                ...(request.concurrency !== undefined ? { concurrency: request.concurrency } : {}),
                ...(request.delayMs !== undefined ? { delayMs: request.delayMs } : {}),
                ...(request.plan ? { plan: JSON.parse(JSON.stringify(request.plan)) } : {}),
                ...(request.runId ? { runId: request.runId } : {}),
                globals: this.plainGlobals(),
                cookies: JSON.parse(JSON.stringify(session.cookieJar.value.all())),
                ...(egress ? { egress: JSON.parse(JSON.stringify(egress)) } : {}),
            },
        ) as CollectionRunResult;
    }

    /**
     * A login early in the run may have set cookies the rest of the app should
     * now hold, so the jar the run finished with replaces ours.
     */
    private async adoptCookies(result: CollectionRunResult): Promise<void> {
        if (!result.cookies) return;
        this.options.session.cookieJar.value = CookieJar.fromObject({ Cookies: result.cookies });
        await this.options.session.saveCookies();
    }

    private async adoptVariables(changes: CollectionRunResult['variableChanges'], environment: ApiEnvironment | null, collection: ApiCollection): Promise<void> {
        if (!changes) return;
        const { session } = this.options;
        session.markScriptSecrets(changes.secrets, environment, collection);

        const replace = (target: { clear(): void; set(key: string, value: any): void }, source: Record<string, unknown>) => {
            target.clear();
            for (const [key, value] of Object.entries(source)) target.set(key, value);
        };

        if (changes.globals) {
            // Rebuilt from the run's values, keeping the user's secret flags.
            const globals = session.globals.value;
            session.globals.value = ApiGlobals.fromObject({
                Variables: changes.globals,
                Secrets: [...globals.Secrets],
                AssistantEditedVariables: [...globals.AssistantEditedVariables],
            });
            await session.saveGlobals();
        }
        if (changes.environment && environment) {
            replace(environment.Variables, changes.environment);
            await this.options.persistEnvironment(environment);
        }
        if (changes.collection) {
            replace(collection.Variables, changes.collection);
            await this.options.store.save(collection);
        }
    }

    /** Stores the OAuth tokens the run got on the configurations they belong to, so the next send reuses them. */
    private async adoptTokens(tokens: CollectionRunResult['oauthTokens'], collection: ApiCollection): Promise<void> {
        if (!tokens?.length) return;
        const byKey = new Map(tokens.map(({ configKey, token }) => [configKey, token]));
        let updated = false;
        const consider = (auth: unknown) => {
            if (!(auth instanceof OAuth2AuthConfig)) return;
            const token = byKey.get(oauthConfigKey(auth));
            if (token) {
                auth.token = token;
                updated = true;
            }
        };
        const walk = (container: TreeContainer & { Auth?: unknown }) => {
            consider(container.Auth);
            container.Requests.forEach(request => consider(request.Auth));
            container.Folders.forEach(walk);
        };
        walk(collection);
        if (updated) await this.options.store.save(collection);
    }
    //#endregion

    //#region constructor
    constructor(options: CollectionRunsOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public expectedCount(collection: ApiCollection, request: CollectionRunRequest): number {
        if (request.plan) return ExecutionPlanCommon.passLength(collection, request.plan.steps) * iterationCount(request);
        const folderPath = request.folderPath;
        const folder = folderPath?.length ? CollectionTreeCommon.containerAt(collection, folderPath) : null;
        const perPass = folderPath
            ? (folder ? CollectionTreeCommon.countRequests(folder) : 0)
            : CollectionTreeCommon.countRequests(collection);
        return perPass * iterationCount(request);
    }

    /** An environment as the main process takes it: a plain object, since class instances don't cross. */
    public static plainEnvironment(environment: ApiEnvironment | null): unknown {
        return environment
            ? JSON.parse(JSON.stringify({
                Id: environment.Id,
                Name: environment.Name,
                Variables: { items: { ...environment.Variables.items } },
                Secrets: [...environment.Secrets],
                AllowExploration: environment.AllowExploration,
            }))
            : null;
    }

    public plainGlobals(): Record<string, unknown> {
        const globals: Record<string, unknown> = {};
        this.options.session.globals.value.Variables.forEach((key, value) => { globals[key] = value; });
        return globals;
    }

    /**
     * What a main-process run of the requests may reach while the assistant
     * has influence, asking about hosts it hasn't seen; undefined otherwise.
     */
    public async egressOf(collection: ApiCollection, requests: ApiRequest[], environment: ApiEnvironment | null): Promise<RunEgress | undefined> {
        return this.options.assistantHasInfluence() ? this.egressFor(collection, requests, environment) : undefined;
    }

    public async run(collection: ApiCollection, request: CollectionRunRequest): Promise<CollectionRunResult> {
        const influenced = this.options.assistantHasInfluence();
        const egress = influenced ? await this.egressFor(collection, this.requestsOf(collection, request), request.environment) : undefined;
        const result = await this.runInMainProcess(collection, request, egress);

        // Without the assistant's influence, the user chose these hosts.
        if (!influenced) this.options.egress.remember(result.results.map(row => row?.response?.resolvedRequest?.url));
        await this.adoptCookies(result);
        this.lastRuns.set(collection.Id, result);
        await this.adoptVariables(result.variableChanges, request.environment, collection);
        await this.adoptTokens(result.oauthTokens, collection);
        return result;
    }

    public lastRun(collection: ApiCollection): CollectionRunResult | null {
        return this.lastRuns.get(collection.Id) ?? null;
    }
    //#endregion
}
