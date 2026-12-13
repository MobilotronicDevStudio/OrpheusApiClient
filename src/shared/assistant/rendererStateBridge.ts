/**
 * The renderer half of the state bridge: answers the main process's
 * operations from the live app state.
 *
 * It is pure, so it can be tested without Electron: the renderer wires
 * {@link RendererStateBridge} to its state.
 */

import type { ApiCollection } from '../models/api/apiCollection';
import type { ApiEnvironment } from '../models/api/apiEnvironment';
import type { ApiGlobals } from '../models/api/apiGlobals';
import type { ApiRequest } from '../models/api/apiRequest';
import type { ExecutionPlan } from '../models/api/executionPlan';
import type { InvariantSuite } from '../models/api/invariantSuite';
import type { ExplorationResult } from '../types/explorationTypes';
import type { CookieJar } from '../api/cookieJar';
import type { ApiResponse } from '../api/apiRequestRunner';
import type { CollectionRunResult } from '../types/collectionRunTypes';
import { ErrorCommon } from '../common/errorCommon';
import { CollectionTreeCommon } from '../models/api/collectionTreeCommon';
import { VariableFlow } from '../api/variableFlow';
import { StateSummaries } from './stateSummaries';
import { collectAppSecrets } from './secretCollector';
import type {
    ActionOutcome,
    ApprovalRequest,
    BridgeOpName,
    BridgeOps,
    BridgeRequestMessage,
    BridgeResponseMessage,
    ChangeOutcome,
    ChangeProposal,
    CreateOutcome,
    CreateProposal,
    DefinitionOutcome,
    DeleteProposal,
    PlanProposal,
    SuiteProposal,
    MoveProposal,
    RunSuiteArgs,
    RequestRef,
    RunCollectionArgs,
    RunPlanArgs,
    RunRequestArgs,
    VariablesProposal,
} from './stateBridgeProtocol';

export interface BridgeStateSource {
    collections(): ApiCollection[];
    environments(): ApiEnvironment[];
    activeEnvironmentId(): string | null;
    globals(): ApiGlobals;
    cookieJar(): CookieJar;
}

/**
 * Actions the renderer performs on the assistant's behalf. Each must behave
 * exactly as the equivalent UI action does: same resolution, cookie jar,
 * OAuth tokens, and saving of script changes.
 */
export interface BridgeActions {
    lastResponse(request: ApiRequest): ApiResponse | null;
    requestApproval(approval: ApprovalRequest): Promise<boolean>;
    runRequest(args: RunRequestArgs, request: ApiRequest): Promise<ApiResponse>;
    runCollection(args: RunCollectionArgs, collection: ApiCollection): Promise<CollectionRunResult>;
    runPlan(args: RunPlanArgs, collection: ApiCollection, plan: ExecutionPlan): Promise<CollectionRunResult>;
    runSuite(args: RunSuiteArgs, collection: ApiCollection, suite: InvariantSuite): Promise<ExplorationResult>;
    lastRun(collection: ApiCollection): CollectionRunResult | null;
    proposeChange(proposal: ChangeProposal, request: ApiRequest): Promise<ChangeOutcome>;
    proposeCreate(proposal: CreateProposal, collection: ApiCollection): Promise<CreateOutcome>;
    proposeMove(proposal: MoveProposal, request: ApiRequest): Promise<ActionOutcome>;
    proposeDelete(proposal: DeleteProposal, request: ApiRequest): Promise<ActionOutcome>;
    proposeVariables(proposal: VariablesProposal): Promise<ActionOutcome>;
    proposeSuite(proposal: SuiteProposal, collection: ApiCollection): Promise<DefinitionOutcome>;
    proposePlan(proposal: PlanProposal, collection: ApiCollection): Promise<DefinitionOutcome>;
}

/**
 * Answers the main process's bridge operations from the renderer's state.
 *
 * Results are deep-copied to plain data: they cross a structured-clone
 * boundary, and handing out live model objects would let a caller mutate state
 * behind the UI's back.
 */
export class RendererStateBridge {
    //#region private
    private readonly source: BridgeStateSource;
    private readonly actions: BridgeActions | undefined;

    private readonly ops: {
        [K in BridgeOpName]: (args: BridgeOps[K]['args']) => BridgeOps[K]['result'] | Promise<BridgeOps[K]['result']>
    } = {
        snapshot: () => ({
            collections: this.source.collections().map(collection => StateSummaries.collection(collection)),
            environments: this.source.environments().map(env => ({
                id: env.Id,
                name: env.Name,
                active: env.Id === this.source.activeEnvironmentId(),
                variableNames: env.Variables.keys(),
                secretNames: env.Secrets.filter(name => env.Variables.has(name)),
                ...(env.AllowExploration ? { allowExploration: true } : {}),
            })),
            globals: {
                variableNames: this.source.globals().Variables.keys(),
                secretNames: this.source.globals().Secrets.filter(name => this.source.globals().Variables.has(name)),
            },
        }),

        secrets: () => collectAppSecrets(this.source),

        getRequest: ({ ref }) => {
            const request = StateSummaries.findRequest(this.source.collections(), ref);
            return request ? { ref, request: RendererStateBridge.toPlain(request.toJSON()) } : null;
        },

        getLastResponse: ({ ref }) => this.requireActions().lastResponse(this.requireRequest(ref)),

        requestApproval: approval => this.requireActions().requestApproval(approval),

        runRequest: args => this.requireActions().runRequest(args, this.requireRequest(args.ref)),

        runCollection: args => this.requireActions().runCollection(args, this.requireCollection(args.collectionId)),

        runPlan: args => {
            const collection = this.requireCollection(args.collectionId);
            return this.requireActions().runPlan(args, collection, this.requirePlan(collection, args.planId));
        },

        runSuite: args => {
            const collection = this.requireCollection(args.collectionId);
            return this.requireActions().runSuite(args, collection, this.requireSuite(collection, args.suiteId));
        },

        getLastRun: ({ collectionId }) => this.requireActions().lastRun(this.requireCollection(collectionId)),

        proposeChange: proposal => this.requireActions().proposeChange(proposal, this.requireRequest(proposal.ref)),

        proposeCreate: proposal => this.requireActions().proposeCreate(proposal, this.requireCollection(proposal.collectionId)),

        proposeMove: proposal => this.requireActions().proposeMove(proposal, this.requireRequest(proposal.ref)),

        proposeDelete: proposal => this.requireActions().proposeDelete(proposal, this.requireRequest(proposal.ref)),

        proposeVariables: proposal => this.requireActions().proposeVariables(proposal),

        getVariableFlow: ({ collectionId }) => {
            const collection = this.requireCollection(collectionId);
            return CollectionTreeCommon.requestsUnder(collection).map(request => ({
                ref: StateSummaries.refOf(collection, request.Id)!,
                name: request.Name,
                method: request.Verb,
                ...VariableFlow.of(request),
            }));
        },

        getSuite: ({ collectionId, suiteId }) => {
            const collection = this.requireCollection(collectionId);
            const suite = collection.InvariantSuites.find(s => s.Id === suiteId);
            return suite ? StateSummaries.suiteDetail(collection, suite) : null;
        },

        getPlan: ({ collectionId, planId }) => {
            const collection = this.requireCollection(collectionId);
            const plan = collection.ExecutionPlans.find(p => p.Id === planId);
            return plan ? StateSummaries.planDetail(collection, plan) : null;
        },

        proposeSuite: proposal => this.requireActions().proposeSuite(proposal, this.requireCollection(proposal.collectionId)),

        proposePlan: proposal => this.requireActions().proposePlan(proposal, this.requireCollection(proposal.collectionId)),
    };

    private static toPlain<T>(value: T): T {
        return value === undefined ? value : JSON.parse(JSON.stringify(value));
    }

    private requireActions(): BridgeActions {
        if (!this.actions) throw new Error('This window does not support assistant actions.');
        return this.actions;
    }
    private requireRequest(ref: RequestRef): ApiRequest {
        const request = StateSummaries.findRequest(this.source.collections(), ref);
        if (!request) throw new Error('That request no longer exists. List the collections again.');
        return request;
    }
    private requireCollection(id: string): ApiCollection {
        const collection = this.source.collections().find(c => c.Id === id);
        if (!collection) throw new Error('That collection is not open.');
        return collection;
    }
    private requirePlan(collection: ApiCollection, id: string): ExecutionPlan {
        const plan = collection.ExecutionPlans.find(p => p.Id === id);
        if (!plan) throw new Error('That execution plan no longer exists. List the collections again.');
        return plan;
    }
    private requireSuite(collection: ApiCollection, id: string): InvariantSuite {
        const suite = collection.InvariantSuites.find(s => s.Id === id);
        if (!suite) throw new Error('That invariant suite no longer exists. List the collections again.');
        return suite;
    }
    //#endregion

    //#region constructor
    /** Without `actions`, only the read operations are answered. */
    constructor(source: BridgeStateSource, actions?: BridgeActions) {
        this.source = source;
        this.actions = actions;
    }
    //#endregion

    //#region public
    public async handle(message: BridgeRequestMessage): Promise<BridgeResponseMessage> {
        try {
            const op = this.ops[message.op] as ((args: unknown) => unknown) | undefined;
            if (!op) throw new Error(`Unknown assistant bridge operation "${String(message.op)}".`);
            return { id: message.id, ok: true, result: RendererStateBridge.toPlain(await op(message.args)) };
        } catch (error) {
            return { id: message.id, ok: false, error: ErrorCommon.messageOf(error) };
        }
    }
    //#endregion
}
