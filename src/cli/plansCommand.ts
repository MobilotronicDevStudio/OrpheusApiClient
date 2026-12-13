/**
 * `orpheus plans`: lists the execution plans of a collection, the names and
 * ids `orpheus run --plan` takes.
 */

import type { ApiCollection } from '../shared/models/api/apiCollection';
import { ExecutionPlanCommon } from '../shared/models/api/executionPlanCommon';
import { CollectionListCommand } from './collectionListCommand';

export const PLANS_HELP = `Usage: orpheus plans <collection> [options]

Lists the execution plans of an Orpheus collection.

Options:
      --json      Print the list as JSON
  -h, --help      Show this help
`;

interface PlanSummary {
    id: string;
    name: string;
    steps: number;
    brokenSteps: number;
    mode: string;
    iterations: number;
    dataRows: number;
}

export class PlansCommand extends CollectionListCommand<PlanSummary> {
    //#region protected
    protected readonly listed = 'execution plans';
    protected readonly columns = ['ID', 'NAME', 'STEPS', 'MODE', 'ITERATIONS'];

    protected summaries(collection: ApiCollection): PlanSummary[] {
        return collection.ExecutionPlans.map(plan => ({
            id: plan.Id,
            name: plan.Name,
            steps: plan.Steps.length,
            brokenSteps: ExecutionPlanCommon.brokenSteps(collection, plan),
            mode: plan.Settings.Mode,
            iterations: plan.DataRows.length || plan.Settings.Iterations,
            dataRows: plan.DataRows.length,
        }));
    }

    protected row(plan: PlanSummary): string[] {
        return [
            plan.id,
            plan.name,
            plan.brokenSteps ? `${plan.steps} (${plan.brokenSteps} broken)` : String(plan.steps),
            plan.mode,
            plan.dataRows ? `${plan.iterations} (data)` : String(plan.iterations),
        ];
    }
    //#endregion

    //#region public
    public readonly help = PLANS_HELP;
    //#endregion
}
