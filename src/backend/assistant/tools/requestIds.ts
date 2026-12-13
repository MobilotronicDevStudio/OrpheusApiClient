import type { RequestRef } from '../../../shared/assistant/stateBridgeProtocol';
import { isRequestUid } from '../../../shared/assistant/requestIdentity';

/**
 * Issues the opaque request ids the model passes back to the tools.
 *
 * A request's id is its session identity (`requestUid`), so it means the same
 * request after others move or are deleted, and the app can name a request
 * in a message (the assistant actions do) without a lookup first. Refs
 * without an identity get a positional id instead.
 */
export class RequestIds {
    //#region private
    private readonly byKey = new Map<string, string>();
    private readonly byId = new Map<string, RequestRef>();
    private next = 1;
    //#endregion

    //#region public
    public idFor(ref: RequestRef): string {
        if (ref.uid) {
            this.byId.set(ref.uid, ref);
            return ref.uid;
        }
        const key = JSON.stringify([ref.collectionId, ref.folderPath, ref.index]);
        let id = this.byKey.get(key);
        if (!id) {
            id = `req_${this.next++}`;
            this.byKey.set(key, id);
        }
        this.byId.set(id, ref);
        return id;
    }

    /**
     * The request an id the model passed refers to.
     *
     * @throws When the id names no request.
     */
    public refFor(id: string): RequestRef {
        const ref = this.byId.get(id);
        if (ref) return ref;
        // An identity the app named directly; the bridge finds it wherever it is.
        if (isRequestUid(id)) return { collectionId: '', folderPath: [], index: -1, uid: id };
        throw new Error(`Unknown request id "${id}". Call list_collections to get current ids.`);
    }
    //#endregion
}
