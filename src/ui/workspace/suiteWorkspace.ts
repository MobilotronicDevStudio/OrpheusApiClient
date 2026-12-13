import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { InvariantSuite } from '@shared/models/api/invariantSuite';
import { InvariantCommon } from '@shared/invariants/invariantCommon';
import { ErrorCommon } from '@shared/common/errorCommon';
import type { ExplorationFailure } from '@shared/types/explorationTypes';
import { DefinitionWorkspace, type DefinitionWorkspaceOptions } from './definitionWorkspace';
import { InvariantSuiteActions } from './invariantSuites';
import type { PlanRuns } from './planRuns';
import type { SuiteNameProblem } from './suiteDraft';
import type { SuiteRunChoice, SuiteRuns } from './suiteRuns';
import type { SuiteTab } from './workspaceTabs';

export interface SuiteWorkspaceOptions extends DefinitionWorkspaceOptions<InvariantSuite, SuiteTab> {
    actions: InvariantSuiteActions;
    runs: Pick<SuiteRuns, 'run' | 'stop'>;
    /** Which environment a suite explores, as for a plan. */
    environmentOf: PlanRuns['environmentOf'];
}

/** A collection's invariant suites in the sidebar and their tabs. */
export class SuiteWorkspace extends DefinitionWorkspace<InvariantSuite, SuiteTab, SuiteNameProblem> {
    //#region private
    private readonly runs: SuiteWorkspaceOptions['runs'];
    private readonly environmentOf: SuiteWorkspaceOptions['environmentOf'];
    //#endregion

    //#region protected
    protected readonly actions: InvariantSuiteActions;

    protected defaultName(collection: ApiCollection): string {
        return InvariantCommon.uniqueName(collection, this.options.t('suites.defaultName'));
    }
    //#endregion

    //#region constructor
    constructor(options: SuiteWorkspaceOptions) {
        super(options);
        this.actions = options.actions;
        this.runs = options.runs;
        this.environmentOf = options.environmentOf;
    }
    //#endregion

    //#region public
    /** Explores the tab's suite as edited, saved or not. */
    public async run(tab: SuiteTab, choice: SuiteRunChoice = {}): Promise<void> {
        const { missing } = this.environmentOf(tab.collection, tab.draft.form.settings.EnvironmentId);
        if (missing) this.options.messages.warning(this.options.t('suites.environmentMissing'));
        try {
            await this.runs.run(tab, choice);
        } catch (error) {
            console.error('Exploration failed:', error);
            this.options.messages.error(this.options.t('suites.runFailed', { error: ErrorCommon.messageOf(error) }));
        }
    }

    public async stop(tab: SuiteTab): Promise<void> {
        try {
            await this.runs.stop(tab);
        } catch (error) {
            this.options.messages.error(ErrorCommon.messageOf(error));
        }
    }

    /** Keeps a failure the exploration found, to replay it on later runs. */
    public async saveFailure(tab: SuiteTab, failure: ExplorationFailure, seed: number): Promise<void> {
        if (InvariantSuiteActions.isSaved(tab.suite, failure)) return;
        await this.actions.saveFailure(tab.collection, tab.suite, failure, seed);
        this.options.messages.success(this.options.t('suites.failureSaved'));
    }

    public removeFailure(tab: SuiteTab, id: string): Promise<void> {
        return this.actions.removeFailure(tab.collection, tab.suite, id);
    }
    //#endregion
}
