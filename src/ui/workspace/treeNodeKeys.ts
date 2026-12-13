import { toRaw } from 'vue';

/**
 * Gives each request and folder in the tree a key of its own, which it keeps
 * however the collection is reordered.
 *
 * The tree remembers which folders are open by key. Keys taken from list
 * positions moved that memory onto another folder whenever one above it was
 * deleted or moved.
 */
export class TreeNodeKeys {
    //#region private
    private readonly keys = new WeakMap<object, string>();
    private next = 1;
    //#endregion

    //#region public
    /** The key of a request or folder; the same object always gets the same key. */
    public keyOf(kind: 'request' | 'folder', item: object): string {
        // The tree reaches items through reactive proxies; the key belongs to the object itself.
        const raw = toRaw(item);
        let key = this.keys.get(raw);
        if (!key) {
            key = `${kind}-${this.next++}`;
            this.keys.set(raw, key);
        }
        return key;
    }
    //#endregion
}
