import type { ApiRequestRunner, ApiResponse, RunOptions } from '@shared/api/apiRequestRunner';
import type { OAuth2TokenProvider } from '@shared/api/oauth2';
import type { SecretValue } from '@shared/assistant/sanitizer';
import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon';
import type { CollectionStore } from './collectionStore';
import type { EgressCheck } from './egressCheck';
import type { WorkspaceSession } from './workspaceSession';

export interface SendView {
    setLoading(request: ApiRequest, loading: boolean): void;
    setResponse(request: ApiRequest, response: ApiResponse): void;
}

export interface RequestSenderOptions {
    runner: ApiRequestRunner;
    cancel: (requestId: string) => Promise<unknown>;
    store: CollectionStore;
    session: WorkspaceSession;
    egress: EgressCheck;
    oauth: OAuth2TokenProvider;
    /** The request workspace, while it is mounted. */
    view: () => SendView | null | undefined;
    environmentFor: (collection: ApiCollection | null) => ApiEnvironment | null;
    /** Whether the assistant changed something the user hasn't reviewed, so every send is checked. */
    assistantHasInfluence: () => boolean;
    appSecrets: () => SecretValue[];
    persistEnvironment: (environment: ApiEnvironment) => Promise<unknown> | undefined;
}

/**
 * Sends requests from the app: the user's own sends and the assistant's.
 * Each resolves against the request's collection and its environment, is
 * checked when the assistant has influence, shows its response in the
 * request's tab, and saves whatever its scripts changed.
 */
export class RequestSender {
    //#region private
    private readonly options: RequestSenderOptions;
    private readonly inFlight = new Map<ApiRequest, string>();
    /**
     * The latest response per request this session, whoever sent it, so the
     * assistant can analyse what the user just saw without sending again.
     */
    private readonly lastResponses = new WeakMap<ApiRequest, ApiResponse>();

    private runOptions(request: ApiRequest, collection: ApiCollection | null): RunOptions {
        return {
            collection: collection ?? undefined,
            folderPath: collection ? CollectionTreeCommon.foldersAbove(collection, request) : [],
            globals: this.options.session.globals.value.Variables,
            oauth: this.options.oauth,
            cookieJar: this.options.session.cookieJar.value,
            // Secrets hidden from the scripts while the assistant's change is unreviewed.
            ...(request.AssistantEdited ? { secrets: this.options.appSecrets() } : {}),
        };
    }

    private async dispatch(
        toSend: ApiRequest,
        request: ApiRequest,
        collection: ApiCollection | null,
        environment: ApiEnvironment | null,
        requestId?: string,
    ): Promise<ApiResponse> {
        const { egress } = this.options;
        const influenced = this.options.assistantHasInfluence();
        const result = await this.options.runner.run(toSend, environment ?? undefined, {
            ...(requestId ? { requestId } : {}),
            ...this.runOptions(request, collection),
            ...(influenced ? { beforeSend: egress.guard(request.Name) } : {}),
        });
        // Without the assistant's influence, the user chose this host.
        if (!influenced) egress.remember([result.resolvedRequest?.url]);
        this.options.view()?.setResponse(request, result);
        this.lastResponses.set(request, result);
        await this.saveChanges(result, environment, collection);
        return result;
    }

    /**
     * Writes back whatever a script changed, and the cookie jar. Only the
     * scopes the runner reported as changed are written, so an ordinary send
     * does not rewrite the user's environment and globals files.
     */
    private async saveChanges(result: ApiResponse, environment: ApiEnvironment | null, collection: ApiCollection | null): Promise<void> {
        const { session } = this.options;
        session.markScriptSecrets(result.secretVariables, environment, collection);

        // Writing the jar after every send would churn the file for nothing, so
        // it is only saved when the response actually carried a Set-Cookie.
        if ((result.cookies?.length ?? 0) > 0) await session.saveCookies();

        const dirty = result.dirtyScopes;
        if (!dirty?.length) return;
        if (dirty.includes('globals')) await session.saveGlobals();
        if (dirty.includes('environment') && environment) await this.options.persistEnvironment(environment);
        if (dirty.includes('collection') && collection) await this.options.store.save(collection);
    }

    /** The collection a send uses: the request's own, else the one the sidebar shows. */
    private collectionOf(request: ApiRequest): ApiCollection | null {
        return this.options.store.ownerOf(request) ?? this.options.store.currentCollection.value;
    }
    //#endregion

    //#region constructor
    constructor(options: RequestSenderOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public async send(request: ApiRequest): Promise<void> {
        const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        this.inFlight.set(request, requestId);
        this.options.view()?.setLoading(request, true);
        try {
            const collection = this.collectionOf(request);
            await this.dispatch(request, request, collection, this.options.environmentFor(collection), requestId);
        } finally {
            this.inFlight.delete(request);
        }
    }

    /**
     * Sends a request the assistant ran, after the user approved it or chose
     * to allow every run.
     */
    public async sendForAssistant(
        toSend: ApiRequest,
        request: ApiRequest,
        collection: ApiCollection,
        environment: ApiEnvironment | null,
    ): Promise<ApiResponse> {
        this.options.view()?.setLoading(request, true);
        try {
            return await this.dispatch(toSend, request, collection, environment);
        } finally {
            this.options.view()?.setLoading(request, false);
        }
    }

    public async cancel(request: ApiRequest): Promise<void> {
        const requestId = this.inFlight.get(request);
        if (requestId) await this.options.cancel(requestId);
    }

    public runOptionsFor(request: ApiRequest): RunOptions {
        return this.runOptions(request, this.collectionOf(request));
    }

    public lastResponse(request: ApiRequest): ApiResponse | null {
        return this.lastResponses.get(request) ?? null;
    }
    //#endregion
}
