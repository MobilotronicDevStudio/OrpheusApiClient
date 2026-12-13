import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { ExecutionPlan } from '@shared/models/api/executionPlan';
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon';
import { ErrorCommon } from '@shared/common/errorCommon';
import { DefinitionWorkspace, type DefinitionWorkspaceOptions } from './definitionWorkspace';
import type { ExecutionPlanActions, PlanNameProblem } from './executionPlans';
import type { PlanRuns } from './planRuns';
import type { PlanTab } from './workspaceTabs';

export interface PlanWorkspaceOptions extends DefinitionWorkspaceOptions<ExecutionPlan, PlanTab> {
    actions: ExecutionPlanActions;
    runs: Pick<PlanRuns, 'environmentOf' | 'run'>;
}

/** A collection's execution plans in the sidebar and their tabs. */
export class PlanWorkspace extends DefinitionWorkspace<ExecutionPlan, PlanTab, PlanNameProblem> {
    //#region private
    private readonly runs: PlanWorkspaceOptions['runs'];
    //#endregion

    //#region protected
    protected readonly actions: ExecutionPlanActions;

    protected defaultName(collection: ApiCollection): string {
        return ExecutionPlanCommon.uniqueName(collection, this.options.t('plans.defaultName'));
    }
    //#endregion

    //#region constructor
    constructor(options: PlanWorkspaceOptions) {
        super(options);
        this.actions = options.actions;
        this.runs = options.runs;
    }
    //#endregion

    //#region public
    public async run(tab: PlanTab): Promise<void> {
        const { missing } = this.runs.environmentOf(tab.collection, tab.draft.form.environmentId);
        if (missing) this.options.messages.warning(this.options.t('plans.environmentMissing'));
        try {
            await this.runs.run(tab);
        } catch (error) {
            console.error('Plan run failed:', error);
            this.options.messages.error(this.options.t('plans.runFailed', { error: ErrorCommon.messageOf(error) }));
        }
    }
    //#endregion
}
