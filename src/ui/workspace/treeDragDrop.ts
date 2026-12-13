import type { TreeOption } from 'naive-ui';
import type { ApiCollectionFolder } from '@shared/models/api/apiCollection';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import { CollectionTreeCommon, type TreeContainer } from '@shared/models/api/collectionTreeCommon';

export type DropPosition = 'before' | 'inside' | 'after';

export interface TreeDragDropOptions {
    collection: () => TreeContainer;
    /** Called after a request or folder moved, so the collection can be saved. */
    onMoved: () => void;
}

/**
 * Reorders a collection by dragging its requests and folders in the tree.
 *
 * The tree is rebuilt from the collection on every render, so moving items
 * in the collection's own lists is all a drop does; the view follows.
 */
export class TreeDragDrop {
    //#region private
    private readonly options: TreeDragDropOptions;

    /**
     * The node being dragged. Naive UI's `allow-drop` is told the drop target
     * but not the source, so the source is kept from `dragstart`.
     */
    private dragging: TreeOption | null = null;

    private static itemOf(node: TreeOption): ApiRequest | ApiCollectionFolder {
        return node.data as ApiRequest | ApiCollectionFolder;
    }

    private listOf(item: ApiRequest | ApiCollectionFolder, isRequest: boolean): unknown[] | null {
        const parent = CollectionTreeCommon.parentOf(this.options.collection(), item);
        if (!parent) return null;
        return isRequest ? parent.Requests : parent.Folders;
    }

    private detach(item: ApiRequest | ApiCollectionFolder, isRequest: boolean): boolean {
        const list = this.listOf(item, isRequest);
        if (!list) return false;
        list.splice(list.indexOf(item), 1);
        return true;
    }

    private static putInside(folder: ApiCollectionFolder, item: ApiRequest | ApiCollectionFolder, isRequest: boolean): void {
        if (isRequest) folder.Requests.push(item as ApiRequest);
        else folder.Folders.push(item as ApiCollectionFolder);
    }

    private putBeside(node: TreeOption, item: ApiRequest | ApiCollectionFolder, position: 'before' | 'after'): boolean {
        const anchor = TreeDragDrop.itemOf(node);
        const siblings = this.listOf(anchor, node.type === 'request');
        if (!siblings) return false;
        const index = siblings.indexOf(anchor);
        siblings.splice(position === 'before' ? index : index + 1, 0, item);
        return true;
    }
    //#endregion

    //#region constructor
    constructor(options: TreeDragDropOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public readonly start = ({ node }: { node: TreeOption }): void => {
        this.dragging = node;
    };

    /**
     * Whether a dragged node may land here.
     *
     * Requests are leaves, so nothing may be dropped inside one; a request can
     * still be dropped before or after it to reorder its list. A folder dropped
     * into itself or one of its own folders would cut that subtree off from
     * the collection, so that is refused.
     */
    public readonly allowDrop = ({ dropPosition, node }: { dropPosition: DropPosition; node: TreeOption }): boolean => {
        if (dropPosition === 'inside' && node.type !== 'folder') return false;
        if (this.dragging?.type === 'folder' && node.type === 'folder') {
            return !CollectionTreeCommon.isWithin(TreeDragDrop.itemOf(this.dragging) as ApiCollectionFolder, TreeDragDrop.itemOf(node) as ApiCollectionFolder);
        }
        return true;
    };

    public readonly drop = ({ node, dragNode, dropPosition }: { node: TreeOption; dragNode: TreeOption; dropPosition: DropPosition }): void => {
        this.dragging = null;
        const item = TreeDragDrop.itemOf(dragNode);
        const isRequest = dragNode.type === 'request';

        // Detached first, so a move within one list finds its place in the
        // list as it will be, not as it was.
        if (!this.detach(item, isRequest)) return;

        if (dropPosition === 'inside') {
            TreeDragDrop.putInside(TreeDragDrop.itemOf(node) as ApiCollectionFolder, item, isRequest);
        } else if (!this.putBeside(node, item, dropPosition)) {
            return;
        }
        this.options.onMoved();
    };
    //#endregion
}
