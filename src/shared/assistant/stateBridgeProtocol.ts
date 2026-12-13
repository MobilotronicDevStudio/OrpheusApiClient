/**
 * What the two halves of the state bridge exchange: the shapes of the app
 * state the assistant sees, the operations it may ask for, and the
 * messages that carry them.
 *
 * The renderer owns the live state (open collections, environments,
 * globals, the cookie jar) while the assistant's MCP server runs in the
 * main process. The bridge lets the server ask the renderer for what it
 * needs over one IPC request/response pair, so a value the user edited a
 * moment ago is what the server sees, and there is exactly one source of
 * truth. The main process sends with {@link StateBridgeClient}; the
 * renderer answers with {@link RendererStateBridge}.
 *
 * Everything crossing the bridge is trusted, unsanitized app data.
 * Sanitizing is the MCP server's job, on the way out to the model: never
 * skip it because something "came from the bridge".
 */

import type { ApiResponse } from '../api/apiRequestRunner';
import type { RequestFlow } from '../api/variableFlow';
import type { DataRow } from '../importExport/dataFile';
import type { ExecutionPlanSettings } from '../models/api/executionPlan';
import type { SuiteInput, SuitePool, SuiteSettings } from '../models/api/invariantSuite';
import type { CollectionRunMode, CollectionRunResult } from '../types/collectionRunTypes';
import type { ExplorationResult } from '../types/explorationTypes';
import type { SecretValue } from './sanitizer';
import type { RequestPatch, VariableChange, VariableScope } from './requestPatch';
import type { requestUid } from './requestIdentity';
import type { StateBridgeClient } from './stateBridgeClient';
import type { RendererStateBridge } from './rendererStateBridge';

/**
 * Locates a request in the tree. Requests have no stable id of their own, so
 * the position is the identity; the MCP server maps these to opaque ids.
 */
export interface RequestRef {
    collectionId: string;
    /** Folder names from the collection root inward; empty for root requests. */
    folderPath: string[];
    /** Position within that folder, which tells same-named requests apart. */
    index: number;
    /**
     * The request's identity for this session (see {@link requestUid}). When
     * present it wins over the position: a request that moved is followed,
     * and one that was deleted no longer resolves, instead of the position
     * silently pointing at a neighbour.
     */
    uid?: string;
}

export interface RequestSummary {
    ref: RequestRef;
    name: string;
    method: string;
    /** As written, placeholders unresolved. */
    url: string;
}

export interface FolderSummary {
    name: string;
    folders: FolderSummary[];
    requests: RequestSummary[];
}

/** The most entries one assistant-started plan run may send. */
export const ASSISTANT_PLAN_RUN_LIMIT = 1000;

/** The most requests one assistant-started exploration may spend exploring. */
export const ASSISTANT_EXPLORATION_LIMIT = 2000;

/** An invariant suite, by names only: never the inputs' values or the rules' source. */
export interface SuiteSummary {
    id: string;
    name: string;
    setup: string[];
    actions: string[];
    probes: string[];
    /** The variables its inputs fill. */
    inputNames: string[];
    poolNames: string[];
    /** The names its rules are reported by. */
    ruleNames: string[];
    noServerErrors: boolean;
    preset: string;
    /** Requests a run spends exploring, as its settings stand. */
    budget: number;
    savedFailures: number;
    environmentId?: string;
    /** What stops it from running, in words; empty when it can run. */
    problems: string[];
    /** Written or changed by the assistant, and the user hasn't reviewed it yet. */
    editedByAssistant?: boolean;
}

export interface PlanSummary {
    id: string;
    name: string;
    steps: number;
    /** Steps whose request or folder is gone; a run skips them. */
    brokenSteps: number;
    mode: CollectionRunMode;
    iterations: number;
    dataRows: number;
    /** What one run sends, every iteration and repeat included. */
    entries: number;
    environmentId?: string;
    /** Plan variable names; values never leave through a summary. */
    variableNames: string[];
    /** Written or changed by the assistant, and the user hasn't reviewed it yet. */
    editedByAssistant?: boolean;
}

/** A request a suite or plan lists: null when it is no longer in the collection. */
export interface ListedRequest {
    ref: RequestRef | null;
    name: string;
}

/** How one request reads and passes on variables, for building suites and plans. */
export interface RequestFlowSummary extends RequestFlow {
    ref: RequestRef;
    name: string;
    method: string;
}

/** A suite as the assistant reads it: requests by ref, never saved failure traces. */
export interface SuiteDetail {
    id: string;
    name: string;
    description: string;
    setup: ListedRequest[];
    actions: (ListedRequest & { weight: number })[];
    inputs: SuiteInput[];
    pools: SuitePool[];
    rules: { name: string; reads: ListedRequest[]; code: string }[];
    noServerErrors: boolean;
    settings: SuiteSettings;
    savedFailures: number;
    editedByAssistant: boolean;
    problems: string[];
}

export type PlanStepDetail = { enabled: boolean; repeat: number; name: string } & (
    | { kind: 'request'; ref: RequestRef | null }
    | { kind: 'folder'; folderPath: string[] | null }
);

/** A plan as the assistant reads it: variable names and data columns, never their values. */
export interface PlanDetail {
    id: string;
    name: string;
    description: string;
    steps: PlanStepDetail[];
    settings: ExecutionPlanSettings;
    environmentId?: string;
    variableNames: string[];
    dataColumns: string[];
    dataRows: number;
    editedByAssistant: boolean;
}

/** Suite settings to change; null clears the seed or the environment. */
export type SuiteSettingsPatch = Partial<Omit<SuiteSettings, 'Seed' | 'EnvironmentId'>> & {
    Seed?: number | null;
    EnvironmentId?: string | null;
};

/** A rule as the assistant writes it: what must hold, what it reads after every step, and the code that checks it. */
export interface RuleDefinition {
    name: string;
    reads: RequestRef[];
    code: string;
}

/** What a new or changed suite has; on a change, every field given replaces the suite's own. */
export interface SuiteDefinition {
    name?: string;
    description?: string;
    setup?: RequestRef[];
    actions?: { ref: RequestRef; weight: number }[];
    inputs?: SuiteInput[];
    pools?: SuitePool[];
    /** Every rule the suite has, in order. */
    rules?: RuleDefinition[];
    noServerErrors?: boolean;
    settings?: SuiteSettingsPatch;
}

export type PlanStepDefinition = { enabled?: boolean; repeat?: number } & ({ ref: RequestRef } | { folderPath: string[] });

/** What a new or changed plan has; on a change, every field given replaces the plan's own. */
export interface PlanDefinition {
    name?: string;
    description?: string;
    steps?: PlanStepDefinition[];
    settings?: Partial<ExecutionPlanSettings>;
    /** Null runs with the collection's environment. */
    environmentId?: string | null;
    variables?: VariableChange;
    dataRows?: DataRow[];
}

/** A new suite when suiteId is absent, otherwise a change to that one. */
export interface SuiteProposal {
    collectionId: string;
    suiteId?: string;
    definition: SuiteDefinition;
    autoApply: boolean;
    client: string;
}

export interface PlanProposal {
    collectionId: string;
    planId?: string;
    definition: PlanDefinition;
    autoApply: boolean;
    client: string;
}

export interface DefinitionOutcome {
    applied: boolean;
    id?: string;
    /** What stops a suite from running, as applied. */
    problems?: string[];
    reason?: string;
}

export interface CollectionSummary {
    id: string;
    name: string;
    /** Collection variable names; values never leave through a summary. */
    variableNames: string[];
    secretNames: string[];
    folders: FolderSummary[];
    requests: RequestSummary[];
    plans: PlanSummary[];
    suites?: SuiteSummary[];
}

export interface EnvironmentSummary {
    id: string;
    name: string;
    active: boolean;
    /** Names only. Values never leave the renderer through a summary. */
    variableNames: string[];
    secretNames: string[];
    /** Whether invariant suites may explore it; only the user can turn it on. */
    allowExploration?: boolean;
}

export interface BridgeSnapshot {
    collections: CollectionSummary[];
    environments: EnvironmentSummary[];
    globals: { variableNames: string[]; secretNames: string[] };
}

export interface RequestDetail {
    ref: RequestRef;
    /** Plain-object form of the request, as persisted. Unsanitized. */
    request: unknown;
}

export interface RunRequestArgs {
    ref: RequestRef;
    /** Environment to resolve against; the active one when omitted. */
    environmentId?: string;
    /** Body version to send; the request's selected one when omitted. */
    bodyVersion?: string;
    /** Script version to run; the request's selected one when omitted. */
    scriptVersion?: string;
}

export interface RunCollectionArgs {
    collectionId: string;
    folderPath?: string[];
    environmentId?: string;
    iterations?: number;
    stopOnFirstFailure?: boolean;
}

export interface RunPlanArgs {
    collectionId: string;
    planId: string;
    /** Environment to run against; the plan's own, else the collection's, when omitted. */
    environmentId?: string;
}

export interface RunSuiteArgs {
    collectionId: string;
    suiteId: string;
    /** Requests to spend exploring, at most {@link ASSISTANT_EXPLORATION_LIMIT}; the suite's own when omitted. */
    budget?: number;
}

export interface ChangeProposal {
    ref: RequestRef;
    /** Fields to change; see `requestPatch.ts`. Validated before it gets here. */
    patch: RequestPatch;
    /** Apply without asking: the user chose "allow all". It can still be undone. */
    autoApply: boolean;
    /** Who asked: the in-app assistant, or the name an external MCP client gave. */
    client: string;
}

export type CreateProposal = {
    collectionId: string;
    /** Folder names from the root; empty for the collection itself. */
    folderPath: string[];
    autoApply: boolean;
    client: string;
} & (
    | { kind: 'request'; request: RequestPatch & { name: string; method: string; url: string } }
    | { kind: 'folder'; name: string }
);

export interface MoveProposal {
    ref: RequestRef;
    toCollectionId: string;
    toFolderPath: string[];
    autoApply: boolean;
    client: string;
}

/** Deleting a request. Always asks the user, whatever the approval mode. */
export interface DeleteProposal {
    ref: RequestRef;
    client: string;
}

export interface VariablesProposal {
    scope: VariableScope;
    environmentId?: string;
    collectionId?: string;
    change: VariableChange;
    autoApply: boolean;
    client: string;
}

export interface ActionOutcome {
    applied: boolean;
    ref?: RequestRef;
    reason?: string;
}

export interface CreateOutcome {
    applied: boolean;
    ref?: RequestRef;
    reason?: string;
}

export interface ChangeOutcome {
    applied: boolean;
    requestName: string;
    reason?: string;
}

export type ApprovalRequest =
    | { tool: 'run_request'; args: RunRequestArgs }
    | { tool: 'run_collection'; args: RunCollectionArgs }
    | { tool: 'run_plan'; args: RunPlanArgs }
    | { tool: 'run_suite'; args: RunSuiteArgs };

export interface BridgeOps {
    /** The tree of collections and the environments, without values. */
    snapshot: { args: Record<string, never>; result: BridgeSnapshot };
    /** Every secret the app holds, for the sanitizer. Never sent to a model. */
    secrets: { args: Record<string, never>; result: SecretValue[] };
    getRequest: { args: { ref: RequestRef }; result: RequestDetail | null };
    /** The response from the last send of a request in this session, if any. */
    getLastResponse: { args: { ref: RequestRef }; result: ApiResponse | null };
    /** Asks the user to approve a run. Resolves false on deny or dismissal. */
    requestApproval: { args: ApprovalRequest; result: boolean };
    /** Sends a saved request exactly as the Send button would. Unsanitized. */
    runRequest: { args: RunRequestArgs; result: ApiResponse };
    /** Runs a collection or folder exactly as the runner dialog would. Unsanitized. */
    runCollection: { args: RunCollectionArgs; result: CollectionRunResult };
    /** Runs a saved execution plan with its own settings. Unsanitized. */
    runPlan: { args: RunPlanArgs; result: CollectionRunResult };
    /** Explores a saved invariant suite, against its own environment. Unsanitized. */
    runSuite: { args: RunSuiteArgs; result: ExplorationResult };
    /** The most recent run of a collection this session, by the user or a tool. */
    getLastRun: { args: { collectionId: string }; result: CollectionRunResult | null };
    /** Shows the user a change and applies it, at once or when they accept it. */
    proposeChange: { args: ChangeProposal; result: ChangeOutcome };
    /** Shows the user a new request or folder and adds it, at once or when they accept it. */
    proposeCreate: { args: CreateProposal; result: CreateOutcome };
    proposeMove: { args: MoveProposal; result: ActionOutcome };
    /** Deletes a request once the user confirms. */
    proposeDelete: { args: DeleteProposal; result: ActionOutcome };
    proposeVariables: { args: VariablesProposal; result: ActionOutcome };
    /** What every request of a collection reads and sets. */
    getVariableFlow: { args: { collectionId: string }; result: RequestFlowSummary[] };
    getSuite: { args: { collectionId: string; suiteId: string }; result: SuiteDetail | null };
    getPlan: { args: { collectionId: string; planId: string }; result: PlanDetail | null };
    /** Shows the user a new or changed suite and applies it, at once or when they accept it. */
    proposeSuite: { args: SuiteProposal; result: DefinitionOutcome };
    proposePlan: { args: PlanProposal; result: DefinitionOutcome };
}

export type BridgeOpName = keyof BridgeOps;

/** Main → renderer. */
export interface BridgeRequestMessage<K extends BridgeOpName = BridgeOpName> {
    id: number;
    op: K;
    args: BridgeOps[K]['args'];
}

/** Renderer → main. */
export type BridgeResponseMessage =
    | { id: number; ok: true; result: unknown }
    | { id: number; ok: false; error: string };
