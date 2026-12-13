import { reactive } from 'vue';
import { IdCommon } from '@shared/common/idCommon';
import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import type { InvariantSuite, SavedFailure } from '@shared/models/api/invariantSuite';
import { InvariantCommon } from '@shared/invariants/invariantCommon';
import { IpcChannel } from '@shared/types/ipc';
import type { ExplorationOptions, ExplorationProgress, ExplorationResult } from '@shared/types/explorationTypes';
import { CollectionRuns } from './collectionRuns';
import type { CollectionFiles } from './collectionStore';
import type { PlanEnvironment } from './planRuns';
import type { SuiteTab } from './workspaceTabs';

type ProgressListener = (channel: string, handler: (event: unknown, progress: ExplorationProgress) => void) => () => void;

export interface SuiteRunsOptions {
    files: CollectionFiles;
    runs: Pick<CollectionRuns, 'egressOf' | 'plainGlobals'>;
    listen: ProgressListener;
    environmentOf: (collection: ApiCollection, environmentId: string | null | undefined) => PlanEnvironment;
}

export interface SuiteRunChoice {
    /** Only checks failures again, without exploring. */
    replayOnly?: boolean;
    /** The failures to check, instead of the suite's saved ones. */
    failures?: SavedFailure[];
}

/**
 * Explores suites from their tabs in the main process, as edited, saved or
 * not. A suite explores once at a time and can be stopped. Exploring never
 * changes the app's variables or cookies: each sequence starts from its own.
 */
export class SuiteRuns {
    //#region private
    private readonly options: SuiteRunsOptions;
    /** The run id of each suite exploring, by suite id. */
    private readonly running = reactive(new Map<string, string>());

    /** The collection as the run sends it: the suite as edited in place of the saved one. */
    private static collectionWith(collection: ApiCollection, suite: InvariantSuite): unknown {
        const data = JSON.parse(collection.toJSONString());
        const suites: unknown[] = Array.isArray(data.InvariantSuites) ? data.InvariantSuites : [];
        const index = suites.findIndex((candidate: any) => candidate?.Id === suite.Id);
        const edited = suite.toJSON();
        data.InvariantSuites = index === -1 ? [...suites, edited] : suites.map((candidate, i) => i === index ? edited : candidate);
        return data;
    }

    /** Sends the exploration to the main process; marking the suite running is left to the caller. */
    private async explore(collection: ApiCollection, suite: InvariantSuite, environment: ApiEnvironment | null, options: ExplorationOptions): Promise<ExplorationResult> {
        const egress = await this.options.runs.egressOf(collection, InvariantCommon.requestsOf(collection, suite), environment);
        return await this.options.files.invoke(
            IpcChannel.EXPLORE_SUITE,
            SuiteRuns.collectionWith(collection, suite),
            CollectionRuns.plainEnvironment(environment),
            {
                ...options,
                globals: this.options.runs.plainGlobals(),
                ...(egress ? { egress: JSON.parse(JSON.stringify(egress)) } : {}),
            },
        ) as ExplorationResult;
    }
    //#endregion

    //#region constructor
    constructor(options: SuiteRunsOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public isRunning(suite: InvariantSuite): boolean {
        return this.running.has(suite.Id);
    }

    /**
     * Explores the tab's suite as edited, showing its progress and outcome in
     * the tab. Null when the suite is already exploring.
     *
     * @throws {Error} when the main process can't be reached; the tab then shows the failure.
     */
    public async run(tab: SuiteTab, choice: SuiteRunChoice = {}): Promise<ExplorationResult | null> {
        const id = tab.suite.Id;
        if (this.running.has(id)) return null;
        const runId = IdCommon.newId();
        this.running.set(id, runId);
        tab.results.begin(!!choice.replayOnly);

        const unsubscribe = this.options.listen(IpcChannel.EXPLORE_PROGRESS, (_event, progress) => {
            if (progress.runId === runId) tab.results.update(progress);
        });
        try {
            const suite = tab.draft.toSuite();
            if (choice.failures) suite.SavedFailures = JSON.parse(JSON.stringify(choice.failures));
            const { environment } = this.options.environmentOf(tab.collection, suite.Settings.EnvironmentId);
            const result = await this.explore(tab.collection, suite, environment, {
                suiteId: suite.Id,
                ...(choice.replayOnly ? { replayOnly: true } : {}),
                runId,
            });
            tab.results.end(result);
            return result;
        } catch (error) {
            tab.results.fail(error instanceof Error ? error.message : String(error));
            throw error;
        } finally {
            unsubscribe();
            this.running.delete(id);
        }
    }

    /**
     * Explores a suite as saved, for the assistant: unsaved edits in its tab
     * are the user's. Null when the suite is already exploring.
     */
    public async runSaved(collection: ApiCollection, suite: InvariantSuite, environment: ApiEnvironment | null, budget?: number): Promise<ExplorationResult | null> {
        if (this.running.has(suite.Id)) return null;
        const runId = IdCommon.newId();
        this.running.set(suite.Id, runId);
        try {
            return await this.explore(collection, suite, environment, { suiteId: suite.Id, ...(budget !== undefined ? { budget } : {}), runId });
        } finally {
            this.running.delete(suite.Id);
        }
    }

    /** Asks the suite's exploration to stop; it then reports what it found so far. */
    public async stop(tab: SuiteTab): Promise<void> {
        const runId = this.running.get(tab.suite.Id);
        if (!runId) return;
        tab.results.markStopping();
        await this.options.files.invoke(IpcChannel.STOP_EXPLORATION, runId);
    }
    //#endregion
}
