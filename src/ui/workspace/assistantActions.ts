import { ApiRequest } from '@shared/models/api/apiRequest';
import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import type { ExecutionPlan } from '@shared/models/api/executionPlan';
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon';
import type { InvariantSuite } from '@shared/models/api/invariantSuite';
import { InvariantCommon } from '@shared/invariants/invariantCommon';
import type { ApiResponse } from '@shared/api/apiRequestRunner';
import type { CollectionRunResult } from '@shared/types/collectionRunTypes';
import type { ExplorationResult } from '@shared/types/explorationTypes';
import type { BridgeActions } from '@shared/assistant/rendererStateBridge';
import { StateSummaries } from '@shared/assistant/stateSummaries';
import {
    ASSISTANT_EXPLORATION_LIMIT,
    ASSISTANT_PLAN_RUN_LIMIT,
    type ActionOutcome,
    type ApprovalRequest,
    type ChangeOutcome,
    type ChangeProposal,
    type CreateOutcome,
    type CreateProposal,
    type DefinitionOutcome,
    type DeleteProposal,
    type MoveProposal,
    type PlanProposal,
    type RunCollectionArgs,
    type RunPlanArgs,
    type RunRequestArgs,
    type RunSuiteArgs,
    type SuiteProposal,
    type VariablesProposal,
} from '@shared/assistant/stateBridgeProtocol';
import type { ApprovalSummary } from '../assistant/approval';
import type { AssistantProposals } from './assistantProposals';
import type { CollectionRuns } from './collectionRuns';
import type { DefinitionProposals } from './definitionProposals';
import type { PlanRuns } from './planRuns';
import type { RequestSender } from './requestSender';
import type { SuiteRuns } from './suiteRuns';
import type { WorkspaceTree } from './workspaceTree';

export interface AssistantActionsOptions {
    collections: () => ApiCollection[];
    /** The collection a request sits in now. */
    ownerOf: (request: ApiRequest) => ApiCollection | null;
    environments: () => ApiEnvironment[];
    /** The environment the collection's requests run against. */
    environmentFor: (collection: ApiCollection) => ApiEnvironment | null;
    tree: WorkspaceTree;
    sender: Pick<RequestSender, 'lastResponse' | 'sendForAssistant'>;
    runs: Pick<CollectionRuns, 'run' | 'lastRun'>;
    planRuns: Pick<PlanRuns, 'environmentOf' | 'requestOf'>;
    suiteRuns: Pick<SuiteRuns, 'runSaved'>;
    proposals: AssistantProposals;
    definitions: DefinitionProposals;
    /** Asks the user; only an explicit yes approves. */
    approve: (summary: ApprovalSummary) => Promise<boolean>;
    t: (key: string, params?: Record<string, unknown>) => string;
}

/**
 * What the assistant can do in the app, answering the MCP server through the
 * state bridge: run things once the user approves, and propose changes for
 * the user to review.
 */
export class AssistantActions implements BridgeActions {
    //#region private
    private readonly options: AssistantActionsOptions;

    private t(key: string, params?: Record<string, unknown>): string {
        return this.options.t(key, params);
    }

    private collection(collectionId: string): ApiCollection {
        const collection = this.options.collections().find(c => c.Id === collectionId);
        if (!collection) throw new Error('That collection is not open.');
        return collection;
    }

    /** The environment asked for by id, else the collection's own. */
    private environment(environmentId: string | undefined, collection: ApiCollection): ApiEnvironment | null {
        if (!environmentId) return this.options.environmentFor(collection);
        const environment = this.options.environments().find(e => e.Id === environmentId);
        if (!environment) throw new Error(this.t('assistant.unknownEnvironment', { id: environmentId }));
        return environment;
    }

    private plan(args: RunPlanArgs): { collection: ApiCollection; plan: ExecutionPlan } {
        const collection = this.collection(args.collectionId);
        const plan = collection.ExecutionPlans.find(p => p.Id === args.planId);
        if (!plan) throw new Error('That execution plan no longer exists.');
        return { collection, plan };
    }

    /** The environment given, else the plan's own, else the collection's. */
    private planEnvironment(args: RunPlanArgs, collection: ApiCollection, plan: ExecutionPlan): ApiEnvironment | null {
        return args.environmentId
            ? this.environment(args.environmentId, collection)
            : this.options.planRuns.environmentOf(collection, plan.EnvironmentId).environment;
    }

    private suite(args: RunSuiteArgs): { collection: ApiCollection; suite: InvariantSuite } {
        const collection = this.collection(args.collectionId);
        const suite = collection.InvariantSuites.find(s => s.Id === args.suiteId);
        if (!suite) throw new Error('That invariant suite no longer exists.');
        return { collection, suite };
    }

    /**
     * What an assistant-started exploration may spend exploring: its own budget,
     * or a smaller one it asked for, never above the limit.
     *
     * @throws {Error} when the budget is above the limit.
     */
    private static suiteBudget(args: RunSuiteArgs, suite: InvariantSuite): number {
        const budget = args.budget ?? InvariantCommon.settingsFor(suite).budget;
        if (!Number.isInteger(budget) || budget < 1 || budget > ASSISTANT_EXPLORATION_LIMIT) {
            throw new Error(`This exploration would spend ${budget} requests, more than the ${ASSISTANT_EXPLORATION_LIMIT} a tool may start. Pass a smaller budget, or ask the user to explore it from the app.`);
        }
        return budget;
    }

    private environmentName(environment: ApiEnvironment | null): string {
        return environment?.Name ?? this.t('assistant.noEnvironment');
    }

    private requestApprovalSummary(args: RunRequestArgs): ApprovalSummary {
        const request = StateSummaries.findRequest(this.options.collections(), args.ref);
        if (!request) throw new Error('That request no longer exists.');
        // Where it is now: it may have moved since the model got its id.
        const collection = this.options.ownerOf(request) ?? this.collection(args.ref.collectionId);
        const environment = this.environment(args.environmentId, collection);
        return {
            title: this.t('assistant.approveRequestTitle'),
            rows: [
                [this.t('assistant.request'), request.Verb + ' ' + request.Name],
                [this.t('assistant.destination'), this.options.tree.destinationOf(request, collection, environment)],
                [this.t('assistant.environment'), this.environmentName(environment)],
            ],
        };
    }

    private planApprovalSummary(args: RunPlanArgs): ApprovalSummary {
        const { collection, plan } = this.plan(args);
        const environment = this.planEnvironment(args, collection, plan);
        const requests = ExecutionPlanCommon.requestsOf(collection, plan.Steps);
        return {
            title: this.t('assistant.approvePlanTitle'),
            rows: [
                [this.t('assistant.collection'), collection.Name],
                [this.t('assistant.plan'), plan.Name],
                [this.t('assistant.requests'), String(StateSummaries.planEntries(collection, plan))],
                [this.t('assistant.destination'), this.options.tree.destinationsOf(requests, collection, environment)],
                [this.t('assistant.environment'), this.environmentName(environment)],
            ],
        };
    }

    private suiteApprovalSummary(args: RunSuiteArgs): ApprovalSummary {
        const { collection, suite } = this.suite(args);
        const { environment } = this.options.planRuns.environmentOf(collection, suite.Settings.EnvironmentId);
        const requests = InvariantCommon.requestsOf(collection, suite);
        return {
            title: this.t('assistant.approveSuiteTitle'),
            note: this.t('assistant.approveSuiteNote'),
            danger: true,
            rows: [
                [this.t('assistant.collection'), collection.Name],
                [this.t('assistant.suite'), suite.Name],
                [this.t('assistant.requests'), this.t('assistant.suiteBudget', { budget: AssistantActions.suiteBudget(args, suite) })],
                [this.t('assistant.destination'), this.options.tree.destinationsOf(requests, collection, environment)],
                [this.t('assistant.environment'), this.environmentName(environment)],
            ],
        };
    }

    private collectionApprovalSummary(args: RunCollectionArgs): ApprovalSummary {
        const { collectionId, folderPath, environmentId, iterations } = args;
        const collection = this.collection(collectionId);
        const environment = this.environment(environmentId, collection);
        const requests = this.options.tree.requestsUnder(collection, folderPath);
        const rows: [string, string][] = [[this.t('assistant.collection'), collection.Name]];
        if (folderPath?.length) rows.push([this.t('assistant.folder'), folderPath.join(' / ')]);
        rows.push([this.t('assistant.requests'), String(requests.length)]);
        rows.push([this.t('assistant.destination'), this.options.tree.destinationsOf(requests, collection, environment)]);
        rows.push([this.t('assistant.environment'), this.environmentName(environment)]);
        if (iterations && iterations > 1) rows.push([this.t('assistant.iterations'), String(iterations)]);
        return { title: this.t('assistant.approveCollectionTitle'), rows };
    }

    /** What the user is asked to approve. */
    private approvalSummary(approval: ApprovalRequest): ApprovalSummary {
        switch (approval.tool) {
            case 'run_request': return this.requestApprovalSummary(approval.args);
            case 'run_plan': return this.planApprovalSummary(approval.args);
            case 'run_suite': return this.suiteApprovalSummary(approval.args);
            default: return this.collectionApprovalSummary(approval.args);
        }
    }
    //#endregion

    //#region constructor
    constructor(options: AssistantActionsOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public lastResponse(request: ApiRequest): ApiResponse | null {
        return this.options.sender.lastResponse(request);
    }

    public lastRun(collection: ApiCollection): CollectionRunResult | null {
        return this.options.runs.lastRun(collection);
    }

    public proposeChange(proposal: ChangeProposal, request: ApiRequest): Promise<ChangeOutcome> {
        return this.options.proposals.proposeChange(proposal, request);
    }

    public proposeCreate(proposal: CreateProposal, collection: ApiCollection): Promise<CreateOutcome> {
        return this.options.proposals.proposeCreation(proposal, collection);
    }

    public proposeMove(proposal: MoveProposal, request: ApiRequest): Promise<ActionOutcome> {
        return this.options.proposals.proposeMove(proposal, request);
    }

    public proposeDelete(proposal: DeleteProposal, request: ApiRequest): Promise<ActionOutcome> {
        return this.options.proposals.proposeDelete(proposal, request);
    }

    public proposeVariables(proposal: VariablesProposal): Promise<ActionOutcome> {
        return this.options.proposals.proposeVariables(proposal);
    }

    public proposeSuite(proposal: SuiteProposal, collection: ApiCollection): Promise<DefinitionOutcome> {
        return this.options.definitions.proposeSuite(proposal, collection);
    }

    public proposePlan(proposal: PlanProposal, collection: ApiCollection): Promise<DefinitionOutcome> {
        return this.options.definitions.proposePlan(proposal, collection);
    }

    public async requestApproval(approval: ApprovalRequest): Promise<boolean> {
        return this.options.approve(this.approvalSummary(approval));
    }

    public async runRequest(args: RunRequestArgs, request: ApiRequest): Promise<ApiResponse> {
        // Where the request is now: it may have moved since the model got its id.
        const collection = this.options.ownerOf(request) ?? this.collection(args.ref.collectionId);
        const environment = this.environment(args.environmentId, collection);

        // A different body version is sent from a copy, so the user's selection
        // in the editor stays as they set it.
        let toSend = request;
        if (args.bodyVersion && args.bodyVersion !== request.SelectedBodyVersion) {
            if (!request.Body?.has(args.bodyVersion)) {
                throw new Error(this.t('assistant.unknownBodyVersion', { name: args.bodyVersion }));
            }
            toSend = ApiRequest.fromJSON(request.toJSONString());
            toSend.SelectedBodyVersion = args.bodyVersion;
        }
        // Likewise a script version other than the selected one.
        if (args.scriptVersion && args.scriptVersion !== request.SelectedScriptVersion) {
            if (!request.Script?.has(args.scriptVersion)) {
                throw new Error(this.t('assistant.unknownScriptVersion', { name: args.scriptVersion }));
            }
            if (toSend === request) toSend = ApiRequest.fromJSON(request.toJSONString());
            toSend.SelectedScriptVersion = args.scriptVersion;
        }

        return this.options.sender.sendForAssistant(toSend, request, collection, environment);
    }

    public async runCollection(args: RunCollectionArgs, collection: ApiCollection): Promise<CollectionRunResult> {
        // Checked here because the main-process runner falls back to the whole
        // collection on an unknown folder: fine for a stale dialog, wrong for a
        // model that asked for one folder.
        this.options.tree.requestsUnder(collection, args.folderPath);
        return this.options.runs.run(collection, {
            mode: 'serial',
            environment: this.environment(args.environmentId, collection),
            iterations: args.iterations ?? 1,
            dataRows: [],
            stopOnFirstFailure: !!args.stopOnFirstFailure,
            folderPath: args.folderPath?.length ? args.folderPath : undefined,
        });
    }

    /** Runs the plan as saved; unsaved edits in its tab are the user's, not the assistant's. */
    public async runPlan(args: RunPlanArgs, collection: ApiCollection, plan: ExecutionPlan): Promise<CollectionRunResult> {
        // Checked again here, so a tool that skipped its own check still cannot start a huge run.
        const entries = StateSummaries.planEntries(collection, plan);
        if (entries > ASSISTANT_PLAN_RUN_LIMIT) {
            throw new Error(`This plan sends ${entries} requests, more than the ${ASSISTANT_PLAN_RUN_LIMIT} a tool may start.`);
        }
        return this.options.runs.run(collection, {
            ...this.options.planRuns.requestOf(collection, plan),
            environment: this.planEnvironment(args, collection, plan),
        });
    }

    /**
     * Explores the suite as saved, against its own environment, which must
     * allow it: the main process refuses otherwise, and only the user can
     * allow it.
     */
    public async runSuite(args: RunSuiteArgs, collection: ApiCollection, suite: InvariantSuite): Promise<ExplorationResult> {
        const budget = AssistantActions.suiteBudget(args, suite);
        const { environment } = this.options.planRuns.environmentOf(collection, suite.Settings.EnvironmentId);
        const result = await this.options.suiteRuns.runSaved(collection, suite, environment, budget);
        if (!result) throw new Error('That suite is already exploring.');
        return result;
    }
    //#endregion
}
