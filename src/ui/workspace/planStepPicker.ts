import type { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection';
import type { ApiHttpVerb } from '@shared/models/api/apiHttpVerb';
import type { PlanStepKind } from '@shared/models/api/executionPlan';
import type { PlanTarget } from './planDraft';

/** A request or folder the picker offers, keyed by kind and id. */
export interface PickerNode {
    key: string;
    label: string;
    kind: PlanStepKind;
    id: string;
    verb?: ApiHttpVerb;
    children?: PickerNode[];
}

type Container = Pick<ApiCollection | ApiCollectionFolder, 'Requests' | 'Folders'>;

/** The collection's tree as the plan step picker offers it, by id. */
export class PlanStepPicker {
    //#region private
    private static nodesOf(container: Container): PickerNode[] {
        return [
            ...container.Requests.map(request => ({
                key: PlanStepPicker.keyOf({ kind: 'request', id: request.Id }),
                label: request.Name,
                kind: 'request' as const,
                id: request.Id,
                verb: request.Verb,
            })),
            ...container.Folders.map(folder => {
                const children = PlanStepPicker.nodesOf(folder);
                return {
                    key: PlanStepPicker.keyOf({ kind: 'folder', id: folder.Id }),
                    label: folder.Name,
                    kind: 'folder' as const,
                    id: folder.Id,
                    ...(children.length ? { children } : {}),
                };
            }),
        ];
    }
    //#endregion

    //#region public
    public static keyOf(target: PlanTarget): string {
        return `${target.kind}:${target.id}`;
    }

    /** Requests before folders at each level, as the collection tree shows them. */
    public static nodes(collection: ApiCollection): PickerNode[] {
        return PlanStepPicker.nodesOf(collection);
    }

    /** The checked requests and folders, in tree order whatever order they were checked in. */
    public static targetsOf(collection: ApiCollection, keys: Iterable<string>): PlanTarget[] {
        const checked = new Set(keys);
        const targets: PlanTarget[] = [];
        const walk = (nodes: PickerNode[]) => {
            for (const node of nodes) {
                if (checked.has(node.key)) targets.push({ kind: node.kind, id: node.id });
                if (node.children) walk(node.children);
            }
        };
        walk(PlanStepPicker.nodes(collection));
        return targets;
    }
    //#endregion
}
