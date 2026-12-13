import { reactive } from 'vue';
import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import type { ExecutionPlan } from '@shared/models/api/executionPlan';
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon';
import type { CollectionRunResult } from '@shared/types/collectionRunTypes';
import type { CollectionRunRequest, CollectionRuns } from './collectionRuns';
import { RunProgressFeed, type RunProgressFeedOptions } from './runProgressFeed';
import type { PlanTab } from './workspaceTabs';

export interface PlanEnvironment {
    environment: ApiEnvironment | null;
    /** The plan names an environment that no longer exists, so the collection's is used. */
    missing: boolean;
}

export interface PlanRunsOptions {
    runs: Pick<CollectionRuns, 'run' | 'expectedCount'>;
    listen: RunProgressFeedOptions['listen'];
    environments: () => ApiEnvironment[];
    /** The environment the collection's requests run against, for a plan bound to none. */
    environmentFor: (collection: ApiCollection) => ApiEnvironment | null;
}

/**
 * Runs execution plans from their tabs, as edited, saved or not, the way a
 * send takes a request's unsaved edits. A plan runs once at a time.
 */
export class PlanRuns {
    //#region private
    private readonly options: PlanRunsOptions;
    private readonly running = reactive(new Set<string>());
    //#endregion

    //#region constructor
    constructor(options: PlanRunsOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public isRunning(plan: ExecutionPlan): boolean {
        return this.running.has(plan.Id);
    }

    public environmentOf(collection: ApiCollection, environmentId: string | null | undefined): PlanEnvironment {
        if (!environmentId) return { environment: this.options.environmentFor(collection), missing: false };
        const bound = this.options.environments().find(environment => environment.Id === environmentId);
        return bound
            ? { environment: bound, missing: false }
            : { environment: this.options.environmentFor(collection), missing: true };
    }

    /** The run a plan as edited stands for. */
    public requestOf(collection: ApiCollection, plan: ExecutionPlan): CollectionRunRequest {
        const options = ExecutionPlanCommon.runOptions(plan);
        return {
            mode: options.mode,
            environment: this.environmentOf(collection, plan.EnvironmentId).environment,
            iterations: options.iterations ?? 1,
            dataRows: options.dataRows ?? [],
            stopOnFirstFailure: !!options.stopOnFirstFailure,
            concurrency: options.concurrency,
            delayMs: options.delayMs,
            plan: options.plan,
        };
    }

    /**
     * Runs the tab's plan as edited, showing its progress and results in the
     * tab. Null when the plan is already running.
     *
     * @throws {Error} when the run fails; the tab's results then stop where they were.
     */
    public async run(tab: PlanTab): Promise<CollectionRunResult | null> {
        const id = tab.plan.Id;
        if (this.running.has(id)) return null;
        this.running.add(id);

        const request = this.requestOf(tab.collection, tab.draft.toPlan());
        const feed = new RunProgressFeed({ listen: this.options.listen });
        const runId = RunProgressFeed.newRunId();
        tab.results.begin(this.options.runs.expectedCount(tab.collection, request));
        feed.start(runId, progress => tab.results.add(progress));
        try {
            const result = await this.options.runs.run(tab.collection, { ...request, runId });
            tab.results.end(result);
            return result;
        } catch (error) {
            tab.results.fail();
            throw error;
        } finally {
            feed.stop();
            this.running.delete(id);
        }
    }
    //#endregion
}
