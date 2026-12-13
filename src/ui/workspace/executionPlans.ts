import type { ApiCollection } from '@shared/models/api/apiCollection';
import { ExecutionPlan } from '@shared/models/api/executionPlan';
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon';

export type PlanNameProblem = 'empty' | 'taken';

/** The part of the workspace the actions keep in step with the plans. */
export interface PlanTabsView {
    openPlan(collection: ApiCollection, plan: ExecutionPlan): void;
    closePlan(plan: ExecutionPlan): void;
    adoptPlanName(plan: ExecutionPlan): void;
}

export interface ExecutionPlanActionsOptions {
    save: (collection: ApiCollection) => Promise<void>;
    view: () => PlanTabsView | null | undefined;
    /** The name a duplicate starts from, before it is made unique. */
    copyName: (name: string) => string;
}

/**
 * Creating, renaming, duplicating and deleting a collection's execution
 * plans. Each saves the collection and keeps the open plan tabs in step.
 */
export class ExecutionPlanActions {
    //#region private
    private readonly options: ExecutionPlanActionsOptions;

    /** @throws {Error} when the name is empty or another plan has it. */
    private requireName(collection: ApiCollection, name: string, except?: ExecutionPlan): string {
        const problem = this.nameProblem(collection, name, except);
        if (problem) throw new Error(problem === 'empty' ? 'A plan needs a name.' : `A plan named "${name.trim()}" already exists.`);
        return name.trim();
    }

    /** The plan as the collection holds it, which is what the tabs compare against. */
    private stored(collection: ApiCollection, id: string): ExecutionPlan {
        return collection.ExecutionPlans.find(plan => plan.Id === id)!;
    }
    //#endregion

    //#region constructor
    constructor(options: ExecutionPlanActionsOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    /** Why a name cannot be used, ignoring case; null when it can. */
    public nameProblem(collection: ApiCollection, name: string, except?: ExecutionPlan): PlanNameProblem | null {
        if (!name.trim()) return 'empty';
        return ExecutionPlanCommon.isNameTaken(collection, name, except?.Id) ? 'taken' : null;
    }

    /**
     * Adds an empty plan and opens it.
     *
     * @throws {Error} when the name is empty or taken.
     */
    public async create(collection: ApiCollection, name: string): Promise<ExecutionPlan> {
        const plan = new ExecutionPlan(this.requireName(collection, name));
        collection.ExecutionPlans.push(plan);
        const stored = this.stored(collection, plan.Id);
        this.options.view()?.openPlan(collection, stored);
        await this.options.save(collection);
        return stored;
    }

    /** @throws {Error} when the name is empty or another plan has it. */
    public async rename(collection: ApiCollection, plan: ExecutionPlan, name: string): Promise<void> {
        plan.Name = this.requireName(collection, name, plan);
        this.options.view()?.adoptPlanName(plan);
        await this.options.save(collection);
    }

    /** Copies a plan as saved, under a free name, right after it, and opens the copy. */
    public async duplicate(collection: ApiCollection, plan: ExecutionPlan): Promise<ExecutionPlan> {
        const copy = ExecutionPlan.copyOf(plan, ExecutionPlanCommon.uniqueName(collection, this.options.copyName(plan.Name)));
        const index = collection.ExecutionPlans.indexOf(plan);
        collection.ExecutionPlans.splice(index === -1 ? collection.ExecutionPlans.length : index + 1, 0, copy);
        const stored = this.stored(collection, copy.Id);
        this.options.view()?.openPlan(collection, stored);
        await this.options.save(collection);
        return stored;
    }

    /** Deletes a plan, closing its tab without asking about unsaved edits. */
    public async remove(collection: ApiCollection, plan: ExecutionPlan): Promise<void> {
        const index = collection.ExecutionPlans.indexOf(plan);
        if (index === -1) return;
        collection.ExecutionPlans.splice(index, 1);
        this.options.view()?.closePlan(plan);
        await this.options.save(collection);
    }
    //#endregion
}
