/**
 * Plain summaries of the app's models, as the assistant's tools see them:
 * collections with their folders, requests, plans and suites, by reference
 * rather than by live object.
 */
import type { ApiCollection, ApiCollectionFolder } from '../models/api/apiCollection';
import type { ApiRequest } from '../models/api/apiRequest';
import type { ExecutionPlan } from '../models/api/executionPlan';
import type { InvariantSuite } from '../models/api/invariantSuite';
import { InvariantCommon } from '../invariants/invariantCommon';
import { ExecutionPlanCommon } from '../models/api/executionPlanCommon';
import { iterationCount } from '../types/collectionRunTypes';
import { CollectionTreeCommon } from '../models/api/collectionTreeCommon';
import { requestUid } from './requestIdentity';
import type {
    CollectionSummary,
    FolderSummary,
    ListedRequest,
    PlanDetail,
    PlanSummary,
    RequestRef,
    RequestSummary,
    SuiteDetail,
    SuiteSummary,
} from './stateBridgeProtocol';

export class StateSummaries {
    //#region private
    private static requests(collectionId: string, folderPath: string[], requests: ApiRequest[]): RequestSummary[] {
        return requests.map((request, index) => ({
            ref: { collectionId, folderPath, index, uid: requestUid(request) },
            name: request.Name,
            method: request.Verb,
            url: request.URL,
        }));
    }

    private static folder(collectionId: string, parentPath: string[], folder: ApiCollectionFolder): FolderSummary {
        const path = [...parentPath, folder.Name];
        return {
            name: folder.Name,
            folders: folder.Folders.map(child => StateSummaries.folder(collectionId, path, child)),
            requests: StateSummaries.requests(collectionId, path, folder.Requests),
        };
    }

    private static plan(collection: ApiCollection, plan: ExecutionPlan): PlanSummary {
        return {
            id: plan.Id,
            name: plan.Name,
            steps: plan.Steps.length,
            brokenSteps: ExecutionPlanCommon.brokenSteps(collection, plan),
            mode: plan.Settings.Mode,
            iterations: plan.Settings.Iterations,
            dataRows: plan.DataRows.length,
            entries: StateSummaries.planEntries(collection, plan),
            ...(plan.EnvironmentId ? { environmentId: plan.EnvironmentId } : {}),
            variableNames: plan.Variables.keys(),
            ...(plan.AssistantEdited ? { editedByAssistant: true } : {}),
        };
    }

    private static suite(collection: ApiCollection, suite: InvariantSuite): SuiteSummary {
        const nameOf = (requestId: string, fallback?: string) =>
            CollectionTreeCommon.findRequestById(collection, requestId)?.request.Name ?? fallback ?? requestId;
        const settings = InvariantCommon.settingsFor(suite);
        return {
            id: suite.Id,
            name: suite.Name,
            setup: suite.Setup.map(ref => nameOf(ref.RequestId, ref.Name)),
            actions: suite.Actions.map(action => nameOf(action.RequestId, action.Name)),
            probes: suite.Probes.map(ref => nameOf(ref.RequestId, ref.Name)),
            inputNames: suite.Inputs.map(input => input.Name),
            poolNames: suite.Pools.map(pool => pool.Name),
            ruleNames: InvariantCommon.namesOf(suite),
            noServerErrors: suite.NoServerErrors,
            preset: suite.Settings.Preset,
            budget: settings.budget,
            savedFailures: suite.SavedFailures.length,
            ...(suite.Settings.EnvironmentId ? { environmentId: suite.Settings.EnvironmentId } : {}),
            problems: InvariantCommon.problems(collection, suite),
            ...(suite.AssistantEdited ? { editedByAssistant: true } : {}),
        };
    }

    private static listed(collection: ApiCollection, requestId: string, fallback?: string): ListedRequest {
        const request = CollectionTreeCommon.findRequestById(collection, requestId)?.request;
        return { ref: StateSummaries.refOf(collection, requestId), name: request?.Name ?? fallback ?? '' };
    }

    /** The request at a ref's position, ignoring its identity. */
    private static requestAt(collections: ApiCollection[], ref: RequestRef): ApiRequest | null {
        const collection = collections.find(c => c.Id === ref.collectionId);
        if (!collection) return null;
        return CollectionTreeCommon.containerAt(collection, ref.folderPath)?.Requests[ref.index] ?? null;
    }
    //#endregion

    //#region public
    /** What one run of a plan sends, as its settings stand. */
    public static planEntries(collection: ApiCollection, plan: ExecutionPlan): number {
        return ExecutionPlanCommon.passLength(collection, plan.Steps) * iterationCount({ iterations: plan.Settings.Iterations, dataRows: plan.DataRows });
    }

    /** Where a request of the collection sits, by its model id; null when it is gone. */
    public static refOf(collection: ApiCollection, requestId: string): RequestRef | null {
        const found = CollectionTreeCommon.findRequestById(collection, requestId);
        const location = found && CollectionTreeCommon.locate(collection, found.request);
        if (!found || !location) return null;
        return { collectionId: collection.Id, folderPath: location.path, index: location.index, uid: requestUid(found.request) };
    }

    public static suiteDetail(collection: ApiCollection, suite: InvariantSuite): SuiteDetail {
        const json = suite.toJSON();
        return {
            id: suite.Id,
            name: suite.Name,
            description: suite.Description,
            setup: suite.Setup.map(ref => StateSummaries.listed(collection, ref.RequestId, ref.Name)),
            actions: suite.Actions.map(action => ({ ...StateSummaries.listed(collection, action.RequestId, action.Name), weight: action.Weight })),
            inputs: json.Inputs,
            pools: json.Pools,
            rules: suite.Rules.map(rule => ({ name: rule.Name, reads: rule.Reads.map(ref => StateSummaries.listed(collection, ref.RequestId, ref.Name)), code: rule.Code })),
            noServerErrors: suite.NoServerErrors,
            settings: json.Settings,
            savedFailures: suite.SavedFailures.length,
            editedByAssistant: suite.AssistantEdited,
            problems: InvariantCommon.problems(collection, suite),
        };
    }

    public static planDetail(collection: ApiCollection, plan: ExecutionPlan): PlanDetail {
        return {
            id: plan.Id,
            name: plan.Name,
            description: plan.Description,
            steps: plan.Steps.map(step => {
                const base = { enabled: step.Enabled, repeat: step.Repeat };
                if (step.Kind === 'request') {
                    const { ref, name } = StateSummaries.listed(collection, step.RequestId, step.Name);
                    return { ...base, kind: 'request' as const, ref, name };
                }
                const found = CollectionTreeCommon.findFolderById(collection, step.FolderId);
                return {
                    ...base,
                    kind: 'folder' as const,
                    folderPath: found ? [...found.ancestry, found.folder].map(folder => folder.Name) : null,
                    name: found?.folder.Name ?? step.Name ?? '',
                };
            }),
            settings: { ...plan.Settings },
            ...(plan.EnvironmentId ? { environmentId: plan.EnvironmentId } : {}),
            variableNames: plan.Variables.keys(),
            dataColumns: [...new Set(plan.DataRows.flatMap(row => Object.keys(row)))],
            dataRows: plan.DataRows.length,
            editedByAssistant: plan.AssistantEdited,
        };
    }

    public static collection(collection: ApiCollection): CollectionSummary {
        return {
            id: collection.Id,
            name: collection.Name,
            variableNames: collection.Variables.keys(),
            secretNames: collection.Secrets.filter(name => collection.Variables.has(name)),
            folders: collection.Folders.map(folder => StateSummaries.folder(collection.Id, [], folder)),
            requests: StateSummaries.requests(collection.Id, [], collection.Requests),
            plans: collection.ExecutionPlans.map(plan => StateSummaries.plan(collection, plan)),
            suites: collection.InvariantSuites.map(suite => StateSummaries.suite(collection, suite)),
        };
    }

    public static findRequest(collections: ApiCollection[], ref: RequestRef): ApiRequest | null {
        const atPosition = StateSummaries.requestAt(collections, ref);
        if (!ref.uid) return atPosition;
        if (atPosition && requestUid(atPosition) === ref.uid) return atPosition;

        // Moved, or the position now holds another request: follow the identity.
        for (const collection of collections) {
            const found = CollectionTreeCommon.requestsUnder(collection).find(r => requestUid(r) === ref.uid);
            if (found) return found;
        }
        return null;
    }
    //#endregion
}
