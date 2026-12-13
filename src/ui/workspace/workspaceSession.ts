import { shallowRef, type ShallowRef } from 'vue';
import { ApiGlobals } from '@shared/models/api/apiGlobals';
import { CookieJar } from '@shared/api/cookieJar';
import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import type { ExecutionPlan } from '@shared/models/api/executionPlan';
import type { InvariantSuite } from '@shared/models/api/invariantSuite';
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon';
import { IpcChannel } from '@shared/types/ipc';
import type { CollectionFiles, CollectionStore } from './collectionStore';

interface RequestSessionTab {
    /** Absent for request tabs, which is all that sessions saved before plans held. */
    kind?: 'request';
    collectionId: string;
    /** Folder names from the collection root, empty for a root-level request. */
    folderPath: string[];
    requestName: string;
    /** Absent in sessions saved before requests had ids. */
    requestId?: string;
}

interface PlanSessionTab {
    kind: 'plan';
    collectionId: string;
    planId: string;
}

interface SuiteSessionTab {
    kind: 'suite';
    collectionId: string;
    suiteId: string;
}

type SessionTab = RequestSessionTab | PlanSessionTab | SuiteSessionTab;

/** An open tab as the session records it; the workspace's tabs fit this shape. */
export type OpenTab =
    | { kind: 'request'; request: ApiRequest }
    | { kind: 'plan'; collection: ApiCollection; plan: ExecutionPlan }
    | { kind: 'suite'; collection: ApiCollection; suite: InvariantSuite };

export interface TabOpeners {
    request: (request: ApiRequest) => void;
    plan: (collection: ApiCollection, plan: ExecutionPlan) => void;
    suite: (collection: ApiCollection, suite: InvariantSuite) => void;
}

export interface WorkspaceSessionOptions {
    files: CollectionFiles;
    store: CollectionStore;
}

/**
 * What the app keeps between launches besides collections and environments:
 * the global variables, the cookie jar, and the tabs that were open. Each is
 * one small file in the data folder.
 */
export class WorkspaceSession {
    //#region private
    private readonly files: CollectionFiles;
    private readonly store: CollectionStore;

    private async loadGlobals(): Promise<void> {
        try {
            const json = await this.files.invoke(IpcChannel.LOAD_GLOBALS) as string | null;
            if (json) this.globals.value = ApiGlobals.fromJSON(json);
        } catch (error) {
            console.error('Failed to load globals:', error);
        }
    }

    private async loadCookies(): Promise<void> {
        try {
            const json = await this.files.invoke(IpcChannel.LOAD_COOKIES) as string | null;
            if (!json) return;
            const jar = CookieJar.fromJSON(json);
            // Cookies that expired while the app was closed should not come back.
            jar.purgeExpired();
            this.cookieJar.value = jar;
        } catch (error) {
            console.error('Failed to load cookies:', error);
        }
    }

    private sessionTabOf(tab: OpenTab): SessionTab | null {
        if (tab.kind === 'plan') return { kind: 'plan', collectionId: tab.collection.Id, planId: tab.plan.Id };
        if (tab.kind === 'suite') return { kind: 'suite', collectionId: tab.collection.Id, suiteId: tab.suite.Id };
        const owner = this.store.ownerOf(tab.request);
        if (!owner) return null;
        return {
            collectionId: owner.Id,
            folderPath: CollectionTreeCommon.foldersAbove(owner, tab.request).map(folder => folder.Name),
            requestName: tab.request.Name,
            requestId: tab.request.Id,
        };
    }

    private reopen(collection: ApiCollection, tab: SessionTab, open: TabOpeners): void {
        if (tab.kind === 'plan') {
            const plan = collection.ExecutionPlans.find(p => p.Id === tab.planId);
            if (plan) open.plan(collection, plan);
            return;
        }
        if (tab.kind === 'suite') {
            const suite = collection.InvariantSuites.find(s => s.Id === tab.suiteId);
            if (suite) open.suite(collection, suite);
            return;
        }
        const request = this.findRequest(collection, tab);
        if (request) open.request(request);
    }

    private findRequest(collection: ApiCollection, tab: RequestSessionTab): ApiRequest | null {
        const byId = tab.requestId ? CollectionTreeCommon.findRequestById(collection, tab.requestId)?.request : undefined;
        return byId ?? CollectionTreeCommon.containerAt(collection, tab.folderPath)?.Requests.find(r => r.Name === tab.requestName) ?? null;
    }
    //#endregion

    //#region constructor
    constructor(options: WorkspaceSessionOptions) {
        this.files = options.files;
        this.store = options.store;
    }
    //#endregion

    //#region public
    public readonly globals: ShallowRef<ApiGlobals> = shallowRef(new ApiGlobals());

    public readonly cookieJar: ShallowRef<CookieJar> = shallowRef(new CookieJar());

    public async load(): Promise<void> {
        await Promise.all([this.loadGlobals(), this.loadCookies()]);
    }

    public async saveGlobals(): Promise<void> {
        try {
            await this.files.invoke(IpcChannel.SAVE_GLOBALS, this.globals.value.toJSONString());
        } catch (error) {
            console.error('Failed to save globals:', error);
        }
    }

    public replaceGlobals(next: ApiGlobals): void {
        this.globals.value = next;
        void this.saveGlobals();
    }

    public async saveCookies(): Promise<void> {
        try {
            await this.files.invoke(IpcChannel.SAVE_COOKIES, JSON.stringify(this.cookieJar.value.toJSON(), null, 2));
        } catch (error) {
            console.error('Failed to save cookies:', error);
        }
    }

    public replaceCookies(next: CookieJar): void {
        this.cookieJar.value = next;
        void this.saveCookies();
    }

    public markScriptSecrets(
        secrets: Partial<Record<string, string[]>> | undefined,
        environment: ApiEnvironment | null,
        collection: ApiCollection | null,
    ): void {
        if (!secrets) return;
        const add = (list: string[], names: string[] | undefined) => {
            for (const name of names ?? []) if (!list.includes(name)) list.push(name);
        };
        if (environment) add(environment.Secrets, secrets.environment);
        if (collection) add(collection.Secrets, secrets.collection);
        add(this.globals.value.Secrets, secrets.globals);
    }

    /**
     * Records the open tabs so the next launch can reopen them. Requests are
     * referenced by id, with their collection path and name as a fallback,
     * rather than by index, so reordering or adding requests between sessions
     * cannot reopen the wrong one. Plans and suites are referenced by id.
     */
    public async saveTabs(openTabs: OpenTab[]): Promise<void> {
        try {
            const tabs = openTabs.flatMap(tab => this.sessionTabOf(tab) ?? []);
            const selectedCollectionId = this.store.currentCollection.value?.Id ?? null;
            await this.files.invoke(IpcChannel.SAVE_SESSION, JSON.stringify({ tabs, selectedCollectionId }, null, 2));
        } catch (error) {
            console.error('Failed to save session:', error);
        }
    }

    /**
     * Reopens the tabs from the previous session. Anything that no longer
     * resolves (a deleted request, a removed collection) is skipped silently:
     * the session file is a convenience, not a source of truth.
     */
    public async restoreTabs(open: TabOpeners): Promise<void> {
        try {
            const json = await this.files.invoke(IpcChannel.LOAD_SESSION) as string | null;
            if (!json) return;

            const session = JSON.parse(json) as { tabs?: SessionTab[]; selectedCollectionId?: string | null };
            const collections = this.store.collections.value;
            if (session.selectedCollectionId) {
                const selected = collections.find(c => c.Id === session.selectedCollectionId);
                if (selected) this.store.currentCollection.value = selected;
            }
            for (const tab of session.tabs ?? []) {
                const collection = collections.find(c => c.Id === tab.collectionId);
                if (collection) this.reopen(collection, tab, open);
            }
        } catch (error) {
            console.error('Failed to restore session:', error);
        }
    }
    //#endregion
}
