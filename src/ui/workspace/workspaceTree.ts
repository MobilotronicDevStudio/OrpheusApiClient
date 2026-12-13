import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import type { ApiGlobals } from '@shared/models/api/apiGlobals';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import { VariableScopes } from '@shared/api/variableScopes';
import { CollectionTreeCommon, type TreeContainer } from '@shared/models/api/collectionTreeCommon';

export interface WorkspaceTreeOptions {
    globals: () => ApiGlobals;
    t: (key: string, params?: Record<string, unknown>) => string;
}

/** Finds requests and folders in the open collections, and where a request would go. */
export class WorkspaceTree {
    //#region private
    private readonly options: WorkspaceTreeOptions;
    //#endregion

    //#region constructor
    constructor(options: WorkspaceTreeOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    /** @throws {Error} when no folder is at the path. */
    public containerAt(collection: ApiCollection, path: string[]): TreeContainer {
        const container = CollectionTreeCommon.containerAt(collection, path);
        if (!container) throw new Error(this.options.t('assistant.unknownFolder', { path: path.join(' / ') }));
        return container;
    }

    /** The requests of a collection, or of one folder in it. */
    public requestsUnder(collection: ApiCollection, folderPath?: string[]): ApiRequest[] {
        return CollectionTreeCommon.requestsUnder(folderPath?.length ? this.containerAt(collection, folderPath) : collection);
    }

    /**
     * Where a request would really go once variables resolve: the one fact an
     * approval must show, since a URL template alone can point anywhere.
     */
    public destinationOf(request: ApiRequest, collection: ApiCollection, environment: ApiEnvironment | null): string {
        const url = new VariableScopes({
            request: request.Variables,
            environment: environment?.Variables,
            collection: collection.Variables,
            globals: this.options.globals().Variables,
        }).resolve(request.URL);
        try {
            const parsed = new URL(url);
            return parsed.protocol + '//' + parsed.host;
        } catch {
            return url;
        }
    }

    /** Several requests' destinations, each once. */
    public destinationsOf(requests: ApiRequest[], collection: ApiCollection, environment: ApiEnvironment | null): string {
        return [...new Set(requests.map(request => this.destinationOf(request, collection, environment)))].join(', ');
    }
    //#endregion
}
