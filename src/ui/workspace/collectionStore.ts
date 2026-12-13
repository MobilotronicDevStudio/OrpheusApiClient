import { effectScope, ref, watch, type EffectScope, type Ref } from 'vue';
import { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon';
import { IpcChannel } from '@shared/types/ipc';

export interface CollectionIndexEntry {
    /** Stable collection id, the key the index is maintained by. */
    id: string;
    /** Display name, kept only so the index is readable by a human. */
    name: string;
    filePath: string;
}

/** The part of the preload bridge the store uses, so tests can supply a fake. */
export interface CollectionFiles {
    invoke(channel: string, ...args: any[]): Promise<unknown>;
}

export interface CollectionStoreOptions {
    files: CollectionFiles;
    reportError: (kind: 'save' | 'load', error: unknown) => void;
}

/**
 * The open collections, which one the sidebar shows, and their files.
 *
 * Every collection is listed in an index file, so it opens again on the next
 * launch. Replacing the list of collections (loading, deleting one) saves
 * every collection and the index, and deletes the files of collections no
 * longer listed. Adding to the list does not: each way of adding saves what
 * it added.
 */
export class CollectionStore {
    //#region private
    private readonly files: CollectionFiles;
    private readonly reportError: CollectionStoreOptions['reportError'];
    private readonly scope: EffectScope = effectScope();
    private index: CollectionIndexEntry[] = [];
    private saving = false;
    /** The collections are being loaded; saves wait until they are. */
    private loading = false;

    private initialize(): void {
        this.scope.run(() => {
            // Not deep: only replacing the list, not adding to it, saves everything.
            watch(this.collections, () => { void this.saveAll(); });
        });
    }

    /**
     * Writes a collection to its file. A collection the user gave a location
     * keeps it; the app never silently moves it into managed storage.
     * Collections without one (imports, for instance) live in the managed
     * folder under their id.
     */
    private async writeFile(collection: ApiCollection): Promise<void> {
        try {
            const filePath = collection.Path ? await this.writeChosenFile(collection) : await this.writeManagedFile(collection);
            if (!filePath) throw new Error('No file path returned');
            collection.Path = filePath;
            this.upsertIndexEntry(collection);
        } catch (error) {
            console.error('Failed to save collection to disk:', error);
            this.reportError('save', error);
        }
    }

    private async writeChosenFile(collection: ApiCollection): Promise<string | null> {
        const result = await this.files.invoke(
            IpcChannel.SAVE_JSON_FILE,
            JSON.parse(collection.toJSONString()),
            collection.Path,
        ) as { success: boolean; filePath?: string };
        return result?.success ? (result.filePath ?? collection.Path ?? null) : null;
    }

    private async writeManagedFile(collection: ApiCollection): Promise<string | null> {
        return await this.files.invoke(IpcChannel.SAVE_COLLECTION_TO_DISK, collection.Id, collection.toJSONString()) as string | null;
    }

    private upsertIndexEntry(collection: ApiCollection): void {
        const existing = this.index.find(entry => entry.id === collection.Id);
        if (existing) {
            existing.name = collection.Name;
            existing.filePath = collection.Path ?? existing.filePath;
        } else if (collection.Path) {
            this.index.push({ id: collection.Id, name: collection.Name, filePath: collection.Path });
        }
    }

    private async writeIndex(): Promise<void> {
        try {
            const ok = await this.files.invoke(IpcChannel.SAVE_COLLECTIONS_INDEX, JSON.stringify(this.index, null, 2));
            if (!ok) throw new Error('Index write returned failure');
        } catch (error) {
            console.error('Failed to save collections index:', error);
            this.reportError('save', error);
        }
    }

    private async saveAll(): Promise<void> {
        if (this.saving || this.loading) return;
        this.saving = true;
        try {
            for (const collection of this.collections.value) await this.writeFile(collection);
            await this.removeClosedFiles();
            await this.writeIndex();
        } finally {
            this.saving = false;
        }
    }

    private async removeClosedFiles(): Promise<void> {
        const openIds = new Set(this.collections.value.map(c => c.Id));
        for (const entry of this.index.filter(e => !openIds.has(e.id))) {
            await this.files.invoke(IpcChannel.REMOVE_COLLECTION_FROM_DISK, entry.filePath);
        }
        this.index = this.index.filter(e => openIds.has(e.id));
    }

    /** Reads one indexed collection, or null when its file is gone or unreadable. */
    private async readIndexed(entry: CollectionIndexEntry): Promise<ApiCollection | null> {
        const json = await this.files.invoke(IpcChannel.LOAD_COLLECTION_BY_PATH, entry.filePath) as string | null;
        if (!json) {
            console.warn(`Collection file not found: ${entry.filePath}`);
            return null;
        }
        try {
            const collection = ApiCollection.fromJSON(json);
            // Index entries written before ids existed carry the id forward from
            // whichever side has one, so a collection keeps its identity across
            // the upgrade instead of being treated as brand new.
            if (entry.id) collection.Id = entry.id;
            collection.Path = entry.filePath;
            return collection;
        } catch (error) {
            console.error(`Failed to parse collection at ${entry.filePath}:`, error);
            return null;
        }
    }
    //#endregion

    //#region constructor
    constructor(options: CollectionStoreOptions) {
        this.files = options.files;
        this.reportError = options.reportError;
        this.initialize();
    }
    //#endregion

    //#region public
    public readonly collections: Ref<ApiCollection[]> = ref([]);

    public readonly currentCollection: Ref<ApiCollection | null> = ref(null);

    public ownerOf(request: ApiRequest): ApiCollection | null {
        return this.collections.value.find(collection => CollectionTreeCommon.contains(collection, request)) ?? null;
    }

    public async load(): Promise<void> {
        this.loading = true;
        try {
            const indexJson = await this.files.invoke(IpcChannel.LOAD_COLLECTIONS_INDEX) as string | null;
            if (!indexJson) return;

            const loaded: ApiCollection[] = [];
            for (const entry of JSON.parse(indexJson) as CollectionIndexEntry[]) {
                const collection = await this.readIndexed(entry);
                if (collection) loaded.push(collection);
            }
            this.index = loaded.map(c => ({ id: c.Id, name: c.Name, filePath: c.Path! }));
            this.collections.value = loaded;
        } catch (error) {
            console.error('Failed to load collections:', error);
            this.reportError('load', error);
        } finally {
            this.loading = false;
        }
    }

    /**
     * Saves a collection: the current one with the index, any other on its own.
     * Skipped while another save of the current collection or a load runs.
     */
    public async save(collection: ApiCollection): Promise<void> {
        if (collection === this.currentCollection.value) await this.saveCurrent();
        else await this.writeFile(collection);
    }

    /** Saves the current collection and the index, unless a save or load is running. */
    public async saveCurrent(): Promise<void> {
        if (this.saving || this.loading || !this.currentCollection.value) return;
        this.saving = true;
        try {
            await this.writeFile(this.currentCollection.value);
            await this.writeIndex();
        } finally {
            this.saving = false;
        }
    }

    /** Saves a collection and the index, whatever else is running. */
    public async saveWithIndex(collection: ApiCollection): Promise<void> {
        await this.writeFile(collection);
        await this.writeIndex();
    }

    /** Opens a collection that has no file yet, shows it, and saves it so it opens next time. */
    public async add(collection: ApiCollection): Promise<void> {
        this.collections.value.push(collection);
        this.currentCollection.value = collection;
        await this.saveWithIndex(collection);
    }

    /** Opens and shows a collection the create dialog already saved. */
    public async addCreated(collection: ApiCollection): Promise<void> {
        this.collections.value.push(collection);
        this.currentCollection.value = collection;
        if (collection.Path) {
            this.upsertIndexEntry(collection);
            await this.writeIndex();
        }
    }

    public remove(collection: ApiCollection): void {
        this.collections.value = this.collections.value.filter(c => c !== collection);
        if (this.currentCollection.value === collection) this.currentCollection.value = null;
    }

    /**
     * Records a collection the edit dialog changed. The dialog can move it to
     * a new location; the file it left behind would otherwise reappear as a
     * duplicate on the next launch.
     */
    public async updated(collection: ApiCollection, oldPath?: string): Promise<void> {
        if (oldPath && oldPath !== collection.Path) {
            await this.files.invoke(IpcChannel.REMOVE_COLLECTION_FROM_DISK, oldPath);
        }
        this.upsertIndexEntry(collection);
        await this.writeIndex();
    }

    public dispose(): void {
        this.scope.stop();
    }
    //#endregion
}
