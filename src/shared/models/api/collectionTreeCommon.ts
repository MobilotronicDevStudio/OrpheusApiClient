import type { ApiCollectionFolder } from './apiCollection';
import type { ApiRequest } from './apiRequest';
import { IdCommon } from '../../common/idCommon';

export interface TreeContainer {
    Requests: ApiRequest[];
    Folders: ApiCollectionFolder[];
}

export interface TreeLocation {
    container: TreeContainer;
    path: string[];
    index: number;
}

/** A request with the folders it sits in, outermost first. */
export interface RequestWithAncestry {
    request: ApiRequest;
    folders: ApiCollectionFolder[];
}

/** A folder with the folders above it, outermost first, the folder itself excluded. */
export interface FolderWithAncestry {
    folder: ApiCollectionFolder;
    ancestry: ApiCollectionFolder[];
}

/**
 * Walks the folder tree of a collection.
 *
 * Every search is depth-first: a container's own requests come before the
 * requests of its folders, and folders in the order they are listed.
 * Requests and folders are matched by identity, folders in a path by name.
 */
export class CollectionTreeCommon {
    //#region private
    private static locateIn(container: TreeContainer, request: ApiRequest, path: string[]): TreeLocation | null {
        const index = container.Requests.indexOf(request);
        if (index >= 0) return { container, path, index };
        for (const folder of container.Folders) {
            const found = CollectionTreeCommon.locateIn(folder, request, [...path, folder.Name]);
            if (found) return found;
        }
        return null;
    }

    private static trailTo(
        folders: ApiCollectionFolder[],
        isTarget: (folder: ApiCollectionFolder) => boolean,
        trail: ApiCollectionFolder[],
    ): ApiCollectionFolder[] | null {
        for (const folder of folders) {
            const path = [...trail, folder];
            if (isTarget(folder)) return path;
            const nested = CollectionTreeCommon.trailTo(folder.Folders, isTarget, path);
            if (nested) return nested;
        }
        return null;
    }

    private static folderIn(folders: ApiCollectionFolder[], id: string, ancestry: ApiCollectionFolder[]): FolderWithAncestry | null {
        for (const folder of folders) {
            if (folder.Id === id) return { folder, ancestry };
            const nested = CollectionTreeCommon.folderIn(folder.Folders, id, [...ancestry, folder]);
            if (nested) return nested;
        }
        return null;
    }
    //#endregion

    //#region public
    public static requestsUnder(container: TreeContainer): ApiRequest[] {
        return [...container.Requests, ...container.Folders.flatMap(folder => CollectionTreeCommon.requestsUnder(folder))];
    }

    /** {@link requestsUnder}, each request with its folders; `ancestry` is what sits above the container. */
    public static requestsWithAncestry(container: TreeContainer, ancestry: ApiCollectionFolder[] = []): RequestWithAncestry[] {
        return [
            ...container.Requests.map(request => ({ request, folders: ancestry })),
            ...container.Folders.flatMap(folder => CollectionTreeCommon.requestsWithAncestry(folder, [...ancestry, folder])),
        ];
    }

    public static findRequestById(container: TreeContainer, id: string): RequestWithAncestry | null {
        return CollectionTreeCommon.requestsWithAncestry(container).find(entry => entry.request.Id === id) ?? null;
    }

    public static findFolderById(container: TreeContainer, id: string): FolderWithAncestry | null {
        return CollectionTreeCommon.folderIn(container.Folders, id, []);
    }

    /**
     * Gives a new id to every request, folder, plan and suite whose id an earlier one
     * already has, so references by id stay unambiguous. The first keeps it.
     */
    public static ensureUniqueIds(container: TreeContainer & { ExecutionPlans?: { Id: string }[]; InvariantSuites?: { Id: string }[] }): void {
        const seen = new Set<string>();
        const claim = (item: { Id: string }) => {
            if (seen.has(item.Id)) item.Id = IdCommon.newId();
            seen.add(item.Id);
        };
        const walk = (current: TreeContainer) => {
            current.Requests.forEach(claim);
            current.Folders.forEach(folder => {
                claim(folder);
                walk(folder);
            });
        };
        walk(container);
        container.ExecutionPlans?.forEach(claim);
        container.InvariantSuites?.forEach(claim);
    }

    public static countRequests(container: TreeContainer): number {
        return container.Folders.reduce((count, folder) => count + CollectionTreeCommon.countRequests(folder), container.Requests.length);
    }

    public static contains(container: TreeContainer, request: ApiRequest): boolean {
        return container.Requests.includes(request) || container.Folders.some(folder => CollectionTreeCommon.contains(folder, request));
    }

    /** The folder at a path of folder names, or the container itself for an empty path. */
    public static containerAt(container: TreeContainer, path: string[]): TreeContainer | null {
        let current = container;
        for (const name of path) {
            const folder = current.Folders.find(f => f.Name === name);
            if (!folder) return null;
            current = folder;
        }
        return current;
    }

    public static locate(container: TreeContainer, request: ApiRequest): TreeLocation | null {
        return CollectionTreeCommon.locateIn(container, request, []);
    }

    public static foldersAbove(container: TreeContainer, request: ApiRequest): ApiCollectionFolder[] {
        return CollectionTreeCommon.trailTo(container.Folders, folder => folder.Requests.includes(request), []) ?? [];
    }

    /** The folder names from the container down to a folder, the folder itself included. */
    public static pathOf(container: TreeContainer, target: ApiCollectionFolder): string[] | null {
        return CollectionTreeCommon.trailTo(container.Folders, folder => folder === target, [])?.map(folder => folder.Name) ?? null;
    }

    public static removeRequest(container: TreeContainer, request: ApiRequest): boolean {
        const location = CollectionTreeCommon.locate(container, request);
        if (!location) return false;
        location.container.Requests.splice(location.index, 1);
        return true;
    }

    /**
     * The container that directly holds a request or a folder: the collection
     * itself or one of its folders.
     */
    public static parentOf(container: TreeContainer, item: ApiRequest | ApiCollectionFolder): TreeContainer | null {
        if ((container.Requests as unknown[]).includes(item) || (container.Folders as unknown[]).includes(item)) return container;
        for (const folder of container.Folders) {
            const parent = CollectionTreeCommon.parentOf(folder, item);
            if (parent) return parent;
        }
        return null;
    }

    /** Whether a folder is another folder or sits anywhere beneath it. */
    public static isWithin(ancestor: ApiCollectionFolder, folder: ApiCollectionFolder): boolean {
        return ancestor === folder || ancestor.Folders.some(child => CollectionTreeCommon.isWithin(child, folder));
    }

    public static removeFolder(container: TreeContainer, folder: ApiCollectionFolder): boolean {
        const index = container.Folders.indexOf(folder);
        if (index >= 0) {
            container.Folders.splice(index, 1);
            return true;
        }
        return container.Folders.some(child => CollectionTreeCommon.removeFolder(child, folder));
    }
    //#endregion
}
