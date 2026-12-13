import type { ApiCollection } from './apiCollection';
import type { ApiRequest } from './apiRequest';
import { CollectionTreeCommon, type RequestWithAncestry } from './collectionTreeCommon';
import type { ExecutionPlan, ExecutionPlanStep } from './executionPlan';
import type { CollectionRunOptions, PlanRunSelection } from '../../types/collectionRunTypes';

export type PlanRunOptions = Pick<CollectionRunOptions, 'mode' | 'concurrency' | 'iterations' | 'dataRows' | 'stopOnFirstFailure' | 'delayMs' | 'plan'>;

export type MissingStepReason = 'requestMissing' | 'folderMissing';

interface ResolvedStepBase {
    step: ExecutionPlanStep;
    stepIndex: number;
}

export type ResolvedPlanStep =
    | (ResolvedStepBase & { state: 'ready'; name: string; items: RequestWithAncestry[] })
    | (ResolvedStepBase & { state: 'disabled' })
    | (ResolvedStepBase & { state: 'missing'; reason: MissingStepReason });

/** Plan steps against the collection they belong to. */
export class ExecutionPlanCommon {
    //#region private
    private static resolveStep(collection: ApiCollection, step: ExecutionPlanStep, stepIndex: number): ResolvedPlanStep {
        if (!step.Enabled) return { state: 'disabled', step, stepIndex };

        if (step.Kind === 'request') {
            const found = CollectionTreeCommon.findRequestById(collection, step.RequestId);
            return found
                ? { state: 'ready', step, stepIndex, name: found.request.Name, items: [found] }
                : { state: 'missing', step, stepIndex, reason: 'requestMissing' };
        }

        const found = CollectionTreeCommon.findFolderById(collection, step.FolderId);
        return found
            ? { state: 'ready', step, stepIndex, name: found.folder.Name, items: CollectionTreeCommon.requestsWithAncestry(found.folder, [...found.ancestry, found.folder]) }
            : { state: 'missing', step, stepIndex, reason: 'folderMissing' };
    }

    private static sameName(a: string, b: string): boolean {
        return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
    }
    //#endregion

    //#region public
    /** Each step, in order: ready with the requests it runs, disabled, or missing its target. */
    public static resolve(collection: ApiCollection, steps: ExecutionPlanStep[]): ResolvedPlanStep[] {
        return steps.map((step, index) => ExecutionPlanCommon.resolveStep(collection, step, index));
    }

    /** The plan as plain data a run can take, across IPC too. */
    public static selection(plan: ExecutionPlan): PlanRunSelection {
        return {
            id: plan.Id,
            name: plan.Name,
            steps: plan.Steps.map(step => ({ ...step })),
            variables: { ...plan.Variables.items },
        };
    }

    /** The run options a plan's settings stand for, its steps and variables included. */
    public static runOptions(plan: ExecutionPlan): PlanRunOptions {
        const settings = plan.Settings;
        return {
            mode: settings.Mode,
            concurrency: settings.Concurrency,
            iterations: settings.Iterations,
            stopOnFirstFailure: settings.StopOnFirstFailure,
            delayMs: settings.DelayMs,
            ...(plan.DataRows.length ? { dataRows: plan.DataRows.map(row => ({ ...row })) } : {}),
            plan: ExecutionPlanCommon.selection(plan),
        };
    }

    /** Every distinct request a plan's steps would send. */
    public static requestsOf(collection: ApiCollection, steps: ExecutionPlanStep[]): ApiRequest[] {
        const requests = ExecutionPlanCommon.resolve(collection, steps)
            .flatMap(resolved => resolved.state === 'ready' ? resolved.items.map(item => item.request) : []);
        return [...new Set(requests)];
    }

    /** Entries in one pass over the steps; a missing step counts once, as it is reported skipped. */
    public static passLength(collection: ApiCollection, steps: ExecutionPlanStep[]): number {
        return ExecutionPlanCommon.resolve(collection, steps).reduce((count, resolved) => {
            if (resolved.state === 'ready') return count + resolved.items.length * resolved.step.Repeat;
            return count + (resolved.state === 'missing' ? 1 : 0);
        }, 0);
    }

    public static brokenSteps(collection: ApiCollection, plan: ExecutionPlan): number {
        return ExecutionPlanCommon.resolve(collection, plan.Steps).filter(resolved => resolved.state === 'missing').length;
    }

    /**
     * The plans a user's key names: the one with that id, else those with that
     * exact name, else those whose name matches ignoring case. More than one
     * means the key is ambiguous.
     */
    public static matching(collection: ApiCollection, key: string): ExecutionPlan[] {
        const plans = collection.ExecutionPlans;
        const byId = plans.filter(plan => plan.Id === key);
        if (byId.length) return byId;
        const exact = plans.filter(plan => plan.Name === key);
        if (exact.length) return exact;
        return plans.filter(plan => ExecutionPlanCommon.sameName(plan.Name, key));
    }

    /** Whether another plan of the collection already has this name, ignoring case. */
    public static isNameTaken(collection: ApiCollection, name: string, exceptId?: string): boolean {
        return collection.ExecutionPlans.some(plan => plan.Id !== exceptId && ExecutionPlanCommon.sameName(plan.Name, name));
    }

    /** `base`, or `base 2`, `base 3`… whichever is first free. */
    public static uniqueName(collection: ApiCollection, base: string): string {
        if (!ExecutionPlanCommon.isNameTaken(collection, base)) return base;
        let n = 2;
        while (ExecutionPlanCommon.isNameTaken(collection, `${base} ${n}`)) n++;
        return `${base} ${n}`;
    }
    //#endregion
}
