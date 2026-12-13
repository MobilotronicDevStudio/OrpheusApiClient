import { reactive, toRaw } from 'vue';
import type { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import type { AuthConfig } from '@shared/authentication/authConfig';
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon';
import { ErrorCommon } from '@shared/common/errorCommon';
import type { CollectionStore } from './collectionStore';

/** The part of the workspace that edits open requests and closes tabs. */
export interface TreeEditingView {
    openRequest(request: ApiRequest): void;
    closePlansOf(collection: ApiCollection): void;
}

export interface CollectionTreeEditingOptions {
    store: Pick<CollectionStore, 'currentCollection' | 'saveCurrent' | 'addCreated' | 'updated' | 'remove'>;
    view: () => TreeEditingView | null | undefined;
    /** Records the open tabs, after any change to them. */
    persistSession: () => void;
    showError: (text: string) => void;
    t: (key: string, params?: Record<string, unknown>) => string;
}

/** Which of the dialogs that edit the tree is open. */
export interface TreeDialogs {
    createCollection: boolean;
    editCollection: boolean;
    createFolder: boolean;
    /** Creating a request, or editing one's name and method. */
    request: boolean;
    folderSettings: boolean;
}

/**
 * The collection tree in the sidebar: what is selected in it, and adding,
 * editing, removing and reordering its collections, folders and requests.
 * Each change is saved to the collection's file.
 */
export class CollectionTreeEditing {
    //#region private
    private readonly options: CollectionTreeEditingOptions;

    /** The same model object, whether either side is Vue's reactive proxy of it. */
    private static same(a: object | null, b: object): boolean {
        return !!a && toRaw(a) === toRaw(b);
    }

    private get collection(): ApiCollection | null {
        return this.options.store.currentCollection.value;
    }

    private saveReporting(errorKey: string, log?: string): void {
        this.options.store.saveCurrent().catch(error => {
            if (log) console.error(log, error);
            this.options.showError(this.options.t(errorKey, { error: ErrorCommon.messageOf(error) }));
        });
    }
    //#endregion

    //#region constructor
    constructor(options: CollectionTreeEditingOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public readonly selection = reactive({
        request: null as ApiRequest | null,
        folder: null as ApiCollectionFolder | null,
    });

    public readonly dialogs: TreeDialogs = reactive({
        createCollection: false,
        editCollection: false,
        createFolder: false,
        request: false,
        folderSettings: false,
    });

    /** What the open dialog works on: the folder to add to, the request or folder being edited. */
    public readonly editing = reactive({
        target: null as ApiCollectionFolder | null,
        request: null as ApiRequest | null,
        folder: null as ApiCollectionFolder | null,
    });

    public selectRequest(request: ApiRequest): void {
        this.selection.request = request;
        this.selection.folder = null;
        this.options.view()?.openRequest(request);
        this.options.persistSession();
    }

    public selectFolder(folder: ApiCollectionFolder): void {
        this.selection.folder = folder;
        this.selection.request = null;
    }

    public selectCollection(collection: ApiCollection): void {
        this.options.store.currentCollection.value = collection;
        this.selection.request = null;
        this.selection.folder = null;
        this.options.persistSession();
    }

    /** Asks for a new request's name and method, to add it to the folder or the collection. */
    public addRequest(folder: ApiCollectionFolder | null): void {
        this.editing.request = null;
        this.editing.target = folder;
        this.dialogs.request = true;
    }

    public editRequest(request: ApiRequest): void {
        this.editing.request = request;
        this.dialogs.request = true;
    }

    public addFolder(folder: ApiCollectionFolder | null): void {
        this.editing.target = folder;
        this.dialogs.createFolder = true;
    }

    public editFolder(folder: ApiCollectionFolder): void {
        this.editing.folder = folder;
        this.dialogs.folderSettings = true;
    }

    public async collectionCreated(collection: ApiCollection): Promise<void> {
        this.dialogs.createCollection = false;
        await this.options.store.addCreated(collection);
    }

    public async collectionUpdated(collection: ApiCollection, oldPath?: string): Promise<void> {
        this.dialogs.editCollection = false;
        await this.options.store.updated(collection, oldPath);
    }

    public folderCreated(folder: ApiCollectionFolder): void {
        const collection = this.collection;
        if (collection) {
            (this.editing.target ?? collection).Folders.push(folder);
            void this.options.store.saveCurrent();
        }
        this.editing.target = null;
        this.dialogs.createFolder = false;
    }

    /** Adds the new request and opens it: its tab is where the rest of it is edited. */
    public requestCreated(request: ApiRequest): void {
        const collection = this.collection;
        if (collection) {
            (this.editing.target ?? collection).Requests.push(request);
            this.selection.request = request;
            this.options.view()?.openRequest(request);
            void this.options.store.saveCurrent();
        }
        this.editing.target = null;
        this.editing.request = null;
        this.dialogs.request = false;
    }

    public requestUpdated(request: ApiRequest): void {
        this.selection.request = request;
        void this.options.store.saveCurrent();
        this.editing.request = null;
        this.dialogs.request = false;
    }

    public folderSettingsSaved(folder: ApiCollectionFolder, name: string, auth: AuthConfig): void {
        folder.Name = name;
        folder.Auth = auth;
        this.saveReporting('collections.saveError');
    }

    /** Drag-and-drop already changed the tree; this makes it durable. */
    public reordered(): void {
        this.saveReporting('collections.saveError');
    }

    public deleteRequest(request: ApiRequest): void {
        const collection = this.collection;
        if (!collection) return;
        CollectionTreeCommon.removeRequest(collection, request);
        if (CollectionTreeEditing.same(this.selection.request, request)) this.selection.request = null;
        void this.options.store.saveCurrent();
    }

    public deleteFolder(folder: ApiCollectionFolder): void {
        const collection = this.collection;
        if (!collection) return;
        CollectionTreeCommon.removeFolder(collection, folder);
        if (CollectionTreeEditing.same(this.selection.folder, folder)) this.selection.folder = null;
        this.saveReporting('folders.deleteError', 'Failed to save collection after deleting folder:');
    }

    public deleteCollection(collection: ApiCollection): void {
        const wasCurrent = CollectionTreeEditing.same(this.collection, collection);
        this.options.view()?.closePlansOf(collection);
        this.options.store.remove(collection);
        if (wasCurrent) {
            this.selection.request = null;
            this.selection.folder = null;
        }
    }
    //#endregion
}
