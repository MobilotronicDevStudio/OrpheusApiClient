/**
 * Finds a collection's requests by the names a person or an agent types.
 *
 * A request's address is its path: folder names and its own name, joined by
 * "/", such as "Orders/Get order". When two requests share a path, each gets
 * its position after a "#" ("Orders/Get order#2"). A request also answers to
 * its id, but only when the file stores one: an id the loader made up would
 * be different the next time the file is read.
 */

import type { ApiCollection } from '../shared/models/api/apiCollection';
import type { ApiRequest } from '../shared/models/api/apiRequest';
import { CollectionTreeCommon } from '../shared/models/api/collectionTreeCommon';
import { CliError } from './cliFiles';

export interface FoundRequest {
    request: ApiRequest;
    /** Folder names from the collection root down to the request. */
    folderPath: string[];
    /** How to name it on the command line. */
    address: string;
    /** Its id, when the file stores one. */
    id?: string;
}

export class RequestLookup {
    //#region private
    private readonly found: FoundRequest[];
    //#endregion

    //#region constructor
    constructor(collection: ApiCollection, storedIds: Set<string>) {
        const listed = CollectionTreeCommon.requestsWithAncestry(collection).map(({ request, folders }) => {
            const folderPath = folders.map(folder => folder.Name);
            return { request, folderPath, path: [...folderPath, request.Name].join('/') };
        });
        const counts = new Map<string, number>();
        for (const { path } of listed) counts.set(path, (counts.get(path) ?? 0) + 1);
        const seen = new Map<string, number>();
        this.found = listed.map(({ request, folderPath, path }) => {
            const position = (seen.get(path) ?? 0) + 1;
            seen.set(path, position);
            return {
                request,
                folderPath,
                address: counts.get(path)! > 1 ? `${path}#${position}` : path,
                ...(storedIds.has(request.Id) ? { id: request.Id } : {}),
            };
        });
    }
    //#endregion

    //#region public
    /** Every request, in the collection's order. */
    public all(): FoundRequest[] {
        return this.found;
    }

    /**
     * The request an address or id names.
     *
     * @throws {CliError} when none does, or the address is a shared path.
     */
    public find(name: string): FoundRequest {
        const wanted = name.trim().replace(/^\/+|\/+$/g, '');
        const byId = this.found.find(entry => entry.id === wanted);
        if (byId) return byId;
        const exact = this.found.find(entry => entry.address === wanted);
        if (exact) return exact;

        const shared = this.found.filter(entry => entry.address.replace(/#\d+$/, '') === wanted);
        if (shared.length > 1) {
            throw new CliError(`More than one request is at "${wanted}". Name one of them:\n${shared.map(entry => `  ${entry.id ?? entry.address}`).join('\n')}`);
        }
        const ignoringCase = this.found.filter(entry => entry.address.toLowerCase() === wanted.toLowerCase());
        if (ignoringCase.length === 1) return ignoringCase[0];

        throw new CliError(`The collection has no request "${wanted}". Run "orpheus requests <collection>" to list them.`);
    }
    //#endregion
}
