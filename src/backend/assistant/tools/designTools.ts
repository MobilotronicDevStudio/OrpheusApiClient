/**
 * Tools that build invariant suites and execution plans: reading how
 * variables flow between requests, reading a suite or plan, and proposing a
 * new or changed one. Suite inputs and plan variables can decide where
 * requests go, so what these tools write is shown to the user as a diff and
 * stays flagged until they review it.
 */
import * as z from 'zod/v4';
import { hasRedaction, validateVariableChange } from '../../../shared/assistant/requestPatch';
import { isCredentialName } from '../../../shared/assistant/sanitizer';
import type {
    BridgeSnapshot,
    ListedRequest,
    PlanDefinition,
    PlanStepDefinition,
    RequestRef,
    SuiteDefinition,
    SuiteSettingsPatch,
} from '../../../shared/assistant/stateBridgeProtocol';
import { PLAN_LIMITS, type ExecutionPlanSettings } from '../../../shared/models/api/executionPlan';
import { SUITE_LIMITS, type InputGenerator, type SuiteInput } from '../../../shared/models/api/invariantSuite';
import { InvariantCommon } from '../../../shared/invariants/invariantCommon';
import { SCRIPT_API_REFERENCE } from '../../../shared/scripting/scriptApiReference';
import type { ScriptSyntaxChecker } from '../../../shared/scripting/scriptContext';
import { MAX_SCRIPT_LENGTH } from './writeTools';
import { ToolGroup } from './toolGroup';

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
const NOT_READ_ONLY = { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false };

const MAX_DATA_ROWS = 1000;
const MAX_LIST = 200;

const name = z.string().min(1).max(200);
const variableName = z.string().min(1).max(200).regex(/^[^{}]+$/, 'Use the bare name, without braces');

const generatorSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('integer'), min: z.number().int(), max: z.number().int() }),
    z.object({ kind: z.literal('decimal'), min: z.number(), max: z.number(), places: z.number().int().min(SUITE_LIMITS.places.min).max(SUITE_LIMITS.places.max) }),
    z.object({ kind: z.literal('string'), maxLength: z.number().int().min(SUITE_LIMITS.stringLength.min).max(SUITE_LIMITS.stringLength.max) }),
    z.object({ kind: z.literal('oneOf'), values: z.array(z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()])).min(1).max(MAX_LIST) }),
    z.object({ kind: z.literal('boolean') }),
    z.object({ kind: z.literal('fromPool'), pool: name }),
]);

type GeneratorArg = z.infer<typeof generatorSchema>;

const suiteFields = {
    description: z.string().max(2000).optional(),
    setup: z.array(z.string()).max(MAX_LIST).optional().describe('Request ids sent at the start of every sequence, in order: a reset, a login'),
    actions: z.array(z.object({
        requestId: z.string(),
        weight: z.number().int().min(SUITE_LIMITS.weight.min).max(SUITE_LIMITS.weight.max).optional().describe('How often it is picked, relative to the others; 1 by default'),
    })).max(MAX_LIST).optional().describe('Request ids the explorer picks from at random: the ones that change state'),
    inputs: z.array(z.object({ name: variableName.describe('The {{variable}} it fills'), generator: generatorSchema })).max(MAX_LIST).optional(),
    pools: z.array(z.object({
        name,
        variables: z.array(variableName).min(1).max(MAX_LIST).describe('Variables a script sets, such as accountId; each value set joins the pool'),
    })).max(MAX_LIST).optional(),
    rules: z.array(z.object({
        name: z.string().min(1).max(200).describe('What must always be true, in words: "money is never created or destroyed"'),
        reads: z.array(z.string()).max(MAX_LIST).optional().describe('Read-only request ids sent after every step so this rule sees the whole state: list all accounts'),
        code: z.string().max(MAX_SCRIPT_LENGTH).describe('The body that checks it, run after every step: use orpheus.expect, or throw'),
    })).max(MAX_LIST).optional().describe('Every rule of the suite, in order; on a change, replaces them all'),
    noServerErrors: z.boolean().optional().describe('The built-in rule that breaks on a 5xx or no response; on by default'),
    settings: z.object({
        preset: z.enum(['quick', 'ci', 'deep', 'custom']).optional().describe('quick 500 requests, ci 2,000 from a fixed seed, deep 20,000, custom uses budget'),
        budget: z.number().int().min(SUITE_LIMITS.budget.min).max(SUITE_LIMITS.budget.max).optional(),
        stepsPerSequence: z.number().int().min(SUITE_LIMITS.stepsPerSequence.min).max(SUITE_LIMITS.stepsPerSequence.max).optional(),
        seed: z.number().int().min(0).max(4_294_967_295).nullable().optional().describe('Null for a new seed each run'),
        inRangeOnly: z.boolean().optional().describe('Make up only values the inputs allow, leaving out those just past their bounds'),
        environmentId: z.string().nullable().optional().describe('Id from list_environments; null for the collection\'s'),
    }).optional(),
};

type SuiteArgs = {
    collectionId: string;
    name?: string;
    description?: string;
    setup?: string[];
    actions?: { requestId: string; weight?: number }[];
    inputs?: { name: string; generator: GeneratorArg }[];
    pools?: { name: string; variables: string[] }[];
    rules?: { name: string; reads?: string[]; code: string }[];
    noServerErrors?: boolean;
    settings?: {
        preset?: 'quick' | 'ci' | 'deep' | 'custom';
        budget?: number;
        stepsPerSequence?: number;
        seed?: number | null;
        inRangeOnly?: boolean;
        environmentId?: string | null;
    }
};

const planFields = {
    description: z.string().max(2000).optional(),
    steps: z.array(z.object({
        requestId: z.string().optional().describe('A request to send'),
        folderPath: z.array(z.string()).min(1).optional().describe('Or a folder to run, by names from the root'),
        enabled: z.boolean().optional(),
        repeat: z.number().int().min(PLAN_LIMITS.repeat.min).max(PLAN_LIMITS.repeat.max).optional(),
    })).max(MAX_LIST).optional().describe('In run order; each step is a requestId or a folderPath'),
    settings: z.object({
        mode: z.enum(['serial', 'parallel']).optional(),
        concurrency: z.number().int().min(PLAN_LIMITS.concurrency.min).max(PLAN_LIMITS.concurrency.max).optional(),
        iterations: z.number().int().min(PLAN_LIMITS.iterations.min).max(PLAN_LIMITS.iterations.max).optional(),
        stopOnFirstFailure: z.boolean().optional(),
        delayMs: z.number().int().min(PLAN_LIMITS.delayMs.min).max(PLAN_LIMITS.delayMs.max).optional(),
    }).optional(),
    environmentId: z.string().nullable().optional().describe('Id from list_environments; null for the collection\'s'),
    variables: z.object({
        set: z.record(variableName, z.string().max(10_000)).optional(),
        remove: z.array(z.string()).optional(),
    }).optional().describe('Plan variables: they win over the environment and lose to the request\'s own'),
    dataRows: z.array(z.record(z.string(), z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()])))
        .max(MAX_DATA_ROWS).optional().describe('One iteration per row, its columns as variables; replaces the plan\'s rows'),
};

type PlanArgs = {
    collectionId: string;
    name?: string;
    description?: string;
    steps?: { requestId?: string; folderPath?: string[]; enabled?: boolean; repeat?: number }[];
    settings?: { mode?: 'serial' | 'parallel'; concurrency?: number; iterations?: number; stopOnFirstFailure?: boolean; delayMs?: number };
    environmentId?: string | null;
    variables?: { set?: Record<string, string>; remove?: string[] };
    dataRows?: Record<string, string | number | boolean | null>[];
};

function toGenerator(generator: GeneratorArg): InputGenerator {
    switch (generator.kind) {
        case 'integer': return { Kind: 'integer', Min: generator.min, Max: generator.max };
        case 'decimal': return { Kind: 'decimal', Min: generator.min, Max: generator.max, Places: generator.places };
        case 'string': return { Kind: 'string', MaxLength: generator.maxLength };
        case 'oneOf': return { Kind: 'oneOf', Values: generator.values };
        case 'boolean': return { Kind: 'boolean' };
        case 'fromPool': return { Kind: 'fromPool', Pool: generator.pool };
    }
}

function fromGenerator(generator: InputGenerator): GeneratorArg {
    switch (generator.Kind) {
        case 'integer': return { kind: 'integer', min: generator.Min, max: generator.Max };
        case 'decimal': return { kind: 'decimal', min: generator.Min, max: generator.Max, places: generator.Places };
        case 'string': return { kind: 'string', maxLength: generator.MaxLength };
        case 'oneOf': return { kind: 'oneOf', values: generator.Values as (string | number | boolean | null)[] };
        case 'boolean': return { kind: 'boolean' };
        case 'fromPool': return { kind: 'fromPool', pool: generator.Pool };
    }
}

function duplicate(names: string[]): string | undefined {
    return names.find((item, index) => names.indexOf(item) !== index);
}

/** Every variable the user marked secret, anywhere: an input or a data column may not fill one. */
function secretNamesOf(snapshot: BridgeSnapshot): string[] {
    return [
        ...snapshot.collections.flatMap(collection => collection.secretNames),
        ...snapshot.environments.flatMap(environment => environment.secretNames),
        ...snapshot.globals.secretNames,
    ];
}

/** Throws when a variable is the user's alone: marked secret, or named like a credential. */
function checkFillable(names: string[], snapshot: BridgeSnapshot, what: string): void {
    const secrets = secretNamesOf(snapshot);
    for (const variable of names) {
        if (secrets.includes(variable) || isCredentialName(variable)) {
            throw new Error(`The ${what} "${variable}" would fill a secret or a credential, which only the user may set. Nothing was changed.`);
        }
    }
}

/** Throws a message for the model when the args carry a withheld value, or name an environment that isn't there. */
function checkCommon(args: object, environmentId: string | null | undefined, snapshot: BridgeSnapshot): void {
    if (hasRedaction(JSON.stringify(args))) throw new Error('Never copy a [REDACTED] value. Nothing was changed.');
    if (environmentId && !snapshot.environments.some(environment => environment.id === environmentId)) {
        throw new Error(`No environment with id ${environmentId}. Call list_environments. Nothing was changed.`);
    }
}

async function checkSuite(args: SuiteArgs, snapshot: BridgeSnapshot, scripts: ScriptSyntaxChecker): Promise<void> {
    checkCommon(args, args.settings?.environmentId, snapshot);
    checkFillable(args.inputs?.map(input => input.name) ?? [], snapshot, 'input');
    const inputName = duplicate(args.inputs?.map(input => input.name) ?? []);
    if (inputName) throw new Error(`Two inputs are named "${inputName}". Nothing was changed.`);
    const poolName = duplicate(args.pools?.map(pool => pool.name) ?? []);
    if (poolName) throw new Error(`Two pools are named "${poolName}". Nothing was changed.`);
    for (const input of args.inputs ?? []) {
        const generator = input.generator;
        if ((generator.kind === 'integer' || generator.kind === 'decimal') && generator.min > generator.max) {
            throw new Error(`The input "${input.name}" has a minimum above its maximum. Nothing was changed.`);
        }
    }
    const ruleName = duplicate(args.rules?.map(rule => rule.name.trim()) ?? []);
    if (ruleName) throw new Error(`Two rules are named "${ruleName}". Nothing was changed.`);
    for (const rule of args.rules ?? []) {
        const error = await scripts.checkSyntax(InvariantCommon.scriptOf({ Id: '', Name: rule.name, Reads: [], Code: rule.code }));
        if (error) throw new Error(`The code of the rule "${rule.name}" does not compile: ${error}. Nothing was changed.`);
    }
}

function checkPlan(args: PlanArgs, snapshot: BridgeSnapshot, secretNames: string[]): void {
    checkCommon(args, args.environmentId, snapshot);
    for (const step of args.steps ?? []) {
        if (!step.requestId === !step.folderPath) throw new Error('Each step needs either a requestId or a folderPath. Nothing was changed.');
    }
    checkFillable([...new Set(args.dataRows?.flatMap(row => Object.keys(row)) ?? [])], snapshot, 'data column');
    if (args.variables) {
        const problem = validateVariableChange(args.variables, [...secretNames, ...secretNamesOf(snapshot)]);
        if (problem) throw new Error(`${problem} Nothing was changed.`);
    }
}

export class DesignTools extends ToolGroup {
    //#region private
    private async requireCollection(collectionId: string): Promise<{ snapshot: BridgeSnapshot; collection: BridgeSnapshot['collections'][number] }> {
        const snapshot = await this.bridge.call('snapshot', {});
        const collection = snapshot.collections.find(candidate => candidate.id === collectionId);
        if (!collection) throw new Error('Pass the collectionId of an open collection, from list_collections.');
        return { snapshot, collection };
    }
    private listed(request: ListedRequest): { requestId: string; name: string } | { name: string; missing: true } {
        return request.ref ? { requestId: this.ids.idFor(request.ref), name: request.name } : { name: request.name, missing: true };
    }

    private refs(requestIds: string[] | undefined): RequestRef[] | undefined {
        return requestIds?.map(id => this.ids.refFor(id));
    }

    private suiteDefinition(args: SuiteArgs): SuiteDefinition {
        const settings = args.settings;
        const patch: SuiteSettingsPatch | undefined = settings && {
            ...(settings.preset !== undefined ? { Preset: settings.preset } : {}),
            ...(settings.budget !== undefined ? { Budget: settings.budget } : {}),
            ...(settings.stepsPerSequence !== undefined ? { StepsPerSequence: settings.stepsPerSequence } : {}),
            ...(settings.seed !== undefined ? { Seed: settings.seed } : {}),
            ...(settings.inRangeOnly !== undefined ? { InRangeOnly: settings.inRangeOnly } : {}),
            ...(settings.environmentId !== undefined ? { EnvironmentId: settings.environmentId } : {}),
        };
        return {
            ...(args.name !== undefined ? { name: args.name } : {}),
            ...(args.description !== undefined ? { description: args.description } : {}),
            ...(args.setup ? { setup: this.refs(args.setup) } : {}),
            ...(args.actions ? { actions: args.actions.map(action => ({ ref: this.ids.refFor(action.requestId), weight: action.weight ?? 1 })) } : {}),
            ...(args.inputs ? { inputs: args.inputs.map((input): SuiteInput => ({ Name: input.name, Generator: toGenerator(input.generator) })) } : {}),
            ...(args.pools ? { pools: args.pools.map(pool => ({ Name: pool.name, Variables: pool.variables })) } : {}),
            ...(args.rules ? { rules: args.rules.map(rule => ({ name: rule.name, reads: this.refs(rule.reads) ?? [], code: rule.code })) } : {}),
            ...(args.noServerErrors !== undefined ? { noServerErrors: args.noServerErrors } : {}),
            ...(patch ? { settings: patch } : {}),
        };
    }

    private planDefinition(args: PlanArgs): PlanDefinition {
        const settings = args.settings;
        const patch: Partial<ExecutionPlanSettings> | undefined = settings && {
            ...(settings.mode !== undefined ? { Mode: settings.mode } : {}),
            ...(settings.concurrency !== undefined ? { Concurrency: settings.concurrency } : {}),
            ...(settings.iterations !== undefined ? { Iterations: settings.iterations } : {}),
            ...(settings.stopOnFirstFailure !== undefined ? { StopOnFirstFailure: settings.stopOnFirstFailure } : {}),
            ...(settings.delayMs !== undefined ? { DelayMs: settings.delayMs } : {}),
        };
        return {
            ...(args.name !== undefined ? { name: args.name } : {}),
            ...(args.description !== undefined ? { description: args.description } : {}),
            ...(args.steps ? {
                steps: args.steps.map((step): PlanStepDefinition => ({
                    ...(step.requestId ? { ref: this.ids.refFor(step.requestId) } : { folderPath: step.folderPath! }),
                    ...(step.enabled !== undefined ? { enabled: step.enabled } : {}),
                    ...(step.repeat !== undefined ? { repeat: step.repeat } : {}),
                })),
            } : {}),
            ...(patch ? { settings: patch } : {}),
            ...(args.environmentId !== undefined ? { environmentId: args.environmentId } : {}),
            ...(args.variables ? { variables: args.variables } : {}),
            ...(args.dataRows ? { dataRows: args.dataRows } : {}),
        };
    }

    /** What to do next with a suite as applied: fix what stops it, or run it once its environment allows it. */
    private static suiteNext(problems: string[], environmentId: string | undefined, snapshot: BridgeSnapshot): string {
        if (problems.length) return 'Fix the problems with update_suite before running it.';
        const environment = environmentId ? snapshot.environments.find(candidate => candidate.id === environmentId) : snapshot.environments.find(candidate => candidate.active);
        if (!environment?.allowExploration) {
            return 'Before it can run, the user must turn on "Allow exploration" for the environment it runs against; only they can. Then offer run_suite.';
        }
        return 'Offer to run it with run_suite.';
    }

    private getVariableFlow(): void {
        this.server.registerTool('get_variable_flow', {
            description:
                'Shows how variables pass between the requests of a collection, for building a suite or a plan: what each ' +
                'request uses ({{placeholders}} and variables its scripts read) and what its scripts set, with the scope. ' +
                'unbound lists the variables some request uses that no request sets and no collection, environment or global ' +
                'variable has: a suite needs an input for each. A variable a script sets, such as an id a create request ' +
                'returns, is what a pool collects. dynamic means a script uses computed names, so the lists may miss some.',
            inputSchema: { collectionId: z.string().describe('Id from list_collections') },
            annotations: READ_ONLY,
        }, this.context.guarded<{ collectionId: string }>(async ({ collectionId }) => {
            const { snapshot, collection } = await this.requireCollection(collectionId);
            const flows = await this.bridge.call('getVariableFlow', { collectionId });
            const defined = new Set([
                ...collection.variableNames,
                ...snapshot.environments.flatMap(environment => environment.variableNames),
                ...snapshot.globals.variableNames,
                ...flows.flatMap(flow => flow.sets.map(write => write.name)),
            ]);
            return {
                requests: flows.map(flow => ({
                    requestId: this.ids.idFor(flow.ref),
                    name: flow.name,
                    method: flow.method,
                    ...(flow.uses.length ? { uses: flow.uses } : {}),
                    ...(flow.sets.length ? { sets: flow.sets.map(write => `${write.name} (${write.scope})`) } : {}),
                    ...(flow.dynamic ? { dynamic: true } : {}),
                })),
                unbound: [...new Set(flows.flatMap(flow => flow.uses))].filter(variable => !defined.has(variable)),
            };
        }));
    }

    private getSuite(): void {
        this.server.registerTool('get_suite', {
            description:
                'Shows an invariant suite in full: its setup and actions, its inputs and how each makes up values, ' +
                'its pools, each rule with what it reads and its code, its settings, and what stops it from running. Saved failures are only counted.',
            inputSchema: {
                collectionId: z.string().describe('Id from list_collections'),
                suiteId: z.string().describe('Id of one of the collection\'s invariantSuites'),
            },
            annotations: READ_ONLY,
        }, this.context.guarded<{ collectionId: string; suiteId: string }>(async ({ collectionId, suiteId }) => {
            const suite = await this.bridge.call('getSuite', { collectionId, suiteId });
            if (!suite) throw new Error('That invariant suite does not exist. List the collections again.');
            const { settings } = suite;
            return {
                id: suite.id,
                name: suite.name,
                ...(suite.description ? { description: suite.description } : {}),
                setup: suite.setup.map(request => this.listed(request)),
                actions: suite.actions.map(action => ({ ...this.listed(action), weight: action.weight })),
                inputs: suite.inputs.map(input => ({ name: input.Name, generator: fromGenerator(input.Generator) })),
                pools: suite.pools.map(pool => ({ name: pool.Name, variables: pool.Variables })),
                rules: suite.rules.map(rule => ({ name: rule.name, reads: rule.reads.map(request => this.listed(request)), code: rule.code })),
                noServerErrors: suite.noServerErrors,
                settings: {
                    preset: settings.Preset,
                    budget: settings.Budget,
                    stepsPerSequence: settings.StepsPerSequence,
                    ...(settings.Seed !== undefined ? { seed: settings.Seed } : {}),
                    inRangeOnly: settings.InRangeOnly === true,
                    ...(settings.EnvironmentId ? { environmentId: settings.EnvironmentId } : {}),
                },
                ...(suite.savedFailures ? { savedFailures: suite.savedFailures } : {}),
                ...(suite.editedByAssistant ? { notReviewed: true } : {}),
                ...(suite.problems.length ? { problems: suite.problems } : {}),
            };
        }));
    }

    private createSuite(): void {
        this.server.registerTool('create_suite', {
            description:
                'Proposes a new invariant suite: rules that must always hold, and how to look for a sequence of requests ' +
                'that breaks one. Call get_variable_flow first. Setup runs at the start of every sequence (a reset, a login). ' +
                'Actions are the requests that change state, picked at random. Each rule is self-contained: a name that says ' +
                'what must always be true, the read-only requests it reads after every step to see the whole state (list all ' +
                'accounts), and code that checks it. Each variable in unbound needs an ' +
                'input; an input whose value an earlier step produces, such as an account id, takes it fromPool, and the ' +
                'pool collects the variables the producing request\'s script sets. Ranges matter: a value just past an ' +
                'input\'s range should be rejected by the API, so when a request does not say what a value allows (how many ' +
                'decimal places, a maximum), ask the user rather than guess. A rule\'s code is the body of its check: use ' +
                'orpheus.expect or throw, read orpheus.step and orpheus.probes[name of a request it reads], and keep totals ' +
                'in orpheus.model, which is the rule\'s own, as actions succeed. Do not call orpheus.invariant. Script API:\n' + SCRIPT_API_REFERENCE +
                '\nThe user sees the suite as a diff and may be asked to accept it; it stays marked not reviewed until they ' +
                'review it. Returns what still stops it from running.',
            inputSchema: { collectionId: z.string().describe('Id from list_collections'), name, ...suiteFields },
            annotations: NOT_READ_ONLY,
        }, this.context.guarded<SuiteArgs & { name: string }>(async args => {
            const { snapshot } = await this.requireCollection(args.collectionId);
            await checkSuite(args, snapshot, this.context.scripts);
            const outcome = await this.context.callUser('proposeSuite', {
                collectionId: args.collectionId, definition: this.suiteDefinition(args), autoApply: this.context.autoApply(), client: this.context.clientName(),
            });
            if (!outcome.applied) throw new Error(outcome.reason ?? 'The user discarded this suite. Do not create it again unless they ask you to.');
            const problems = outcome.problems ?? [];
            return {
                created: true,
                suiteId: outcome.id,
                ...(problems.length ? { problems } : {}),
                next: DesignTools.suiteNext(problems, args.settings?.environmentId ?? undefined, snapshot),
            };
        }));
    }

    private updateSuite(): void {
        this.server.registerTool('update_suite', {
            description:
                'Proposes changes to an invariant suite. Every field given replaces the suite\'s own, whole: pass all the ' +
                'actions to change one (read them with get_suite first). Settings change only the keys given. Saved ' +
                'failures are kept. Refused while the suite\'s tab has unsaved edits. The user sees the change as a diff.',
            inputSchema: {
                collectionId: z.string().describe('Id from list_collections'),
                suiteId: z.string().describe('Id of one of the collection\'s invariantSuites'),
                name: name.optional(),
                ...suiteFields,
            },
            annotations: { ...NOT_READ_ONLY, idempotentHint: true },
        }, this.context.guarded<SuiteArgs & { suiteId: string }>(async args => {
            const { snapshot } = await this.requireCollection(args.collectionId);
            await checkSuite(args, snapshot, this.context.scripts);
            const outcome = await this.context.callUser('proposeSuite', {
                collectionId: args.collectionId, suiteId: args.suiteId, definition: this.suiteDefinition(args),
                autoApply: this.context.autoApply(), client: this.context.clientName(),
            });
            if (!outcome.applied) throw new Error(outcome.reason ?? 'The user discarded this change. Do not make it again unless they ask you to.');
            const problems = outcome.problems ?? [];
            const environmentId = args.settings?.environmentId === undefined
                ? (await this.bridge.call('getSuite', { collectionId: args.collectionId, suiteId: args.suiteId }))?.settings.EnvironmentId
                : args.settings.environmentId ?? undefined;
            return { applied: true, ...(problems.length ? { problems } : {}), next: DesignTools.suiteNext(problems, environmentId, snapshot) };
        }));
    }

    private getPlan(): void {
        this.server.registerTool('get_plan', {
            description:
                'Shows an execution plan: its steps in order (requests and folders), its settings and environment, its ' +
                'variable names and the columns of its data rows. Values are never shown.',
            inputSchema: {
                collectionId: z.string().describe('Id from list_collections'),
                planId: z.string().describe('Id of one of the collection\'s executionPlans'),
            },
            annotations: READ_ONLY,
        }, this.context.guarded<{ collectionId: string; planId: string }>(async ({ collectionId, planId }) => {
            const plan = await this.bridge.call('getPlan', { collectionId, planId });
            if (!plan) throw new Error('That execution plan does not exist. List the collections again.');
            const { settings } = plan;
            return {
                id: plan.id,
                name: plan.name,
                ...(plan.description ? { description: plan.description } : {}),
                steps: plan.steps.map(step => ({
                    ...(step.kind === 'request'
                        ? this.listed({ ref: step.ref, name: step.name })
                        : step.folderPath ? { folderPath: step.folderPath } : { name: step.name, missing: true }),
                    ...(step.enabled ? {} : { enabled: false }),
                    ...(step.repeat > 1 ? { repeat: step.repeat } : {}),
                })),
                settings: {
                    mode: settings.Mode,
                    ...(settings.Mode === 'parallel' ? { concurrency: settings.Concurrency } : {}),
                    iterations: settings.Iterations,
                    stopOnFirstFailure: settings.StopOnFirstFailure,
                    delayMs: settings.DelayMs,
                },
                ...(plan.environmentId ? { environmentId: plan.environmentId } : {}),
                ...(plan.variableNames.length ? { variables: plan.variableNames } : {}),
                ...(plan.dataRows ? { dataRows: plan.dataRows, dataColumns: plan.dataColumns } : {}),
                ...(plan.editedByAssistant ? { notReviewed: true } : {}),
            };
        }));
    }

    private createPlan(): void {
        this.server.registerTool('create_plan', {
            description:
                'Proposes a new execution plan: requests and folders to run in order, with their settings, an environment, ' +
                'plan variables and data rows (one iteration per row). Order steps so each one runs after the request that ' +
                'sets what it uses (get_variable_flow shows that). The user sees the plan as a diff and may be asked to ' +
                'accept it; it stays marked not reviewed until they review it. Run it with run_plan.',
            inputSchema: { collectionId: z.string().describe('Id from list_collections'), name, ...planFields },
            annotations: NOT_READ_ONLY,
        }, this.context.guarded<PlanArgs & { name: string }>(async args => {
            const { snapshot, collection } = await this.requireCollection(args.collectionId);
            checkPlan(args, snapshot, collection.secretNames);
            const outcome = await this.context.callUser('proposePlan', {
                collectionId: args.collectionId, definition: this.planDefinition(args), autoApply: this.context.autoApply(), client: this.context.clientName(),
            });
            if (!outcome.applied) throw new Error(outcome.reason ?? 'The user discarded this plan. Do not create it again unless they ask you to.');
            return { created: true, planId: outcome.id, next: 'Offer to run it with run_plan.' };
        }));
    }

    private updatePlan(): void {
        this.server.registerTool('update_plan', {
            description:
                'Proposes changes to an execution plan. Steps and data rows, when given, replace the plan\'s own, whole ' +
                '(read them with get_plan first); settings and variables change only the keys given. Refused while the ' +
                'plan\'s tab has unsaved edits. The user sees the change as a diff.',
            inputSchema: {
                collectionId: z.string().describe('Id from list_collections'),
                planId: z.string().describe('Id of one of the collection\'s executionPlans'),
                name: name.optional(),
                ...planFields,
            },
            annotations: { ...NOT_READ_ONLY, idempotentHint: true },
        }, this.context.guarded<PlanArgs & { planId: string }>(async args => {
            const { snapshot, collection } = await this.requireCollection(args.collectionId);
            checkPlan(args, snapshot, collection.secretNames);
            const outcome = await this.context.callUser('proposePlan', {
                collectionId: args.collectionId, planId: args.planId, definition: this.planDefinition(args),
                autoApply: this.context.autoApply(), client: this.context.clientName(),
            });
            if (!outcome.applied) throw new Error(outcome.reason ?? 'The user discarded this change. Do not make it again unless they ask you to.');
            return { applied: true };
        }));
    }
    //#endregion

    //#region public
    /** Registers the tools, in the order clients list them. */
    public register(): void {
        this.getVariableFlow();
        this.getSuite();
        this.createSuite();
        this.updateSuite();
        this.getPlan();
        this.createPlan();
        this.updatePlan();
    }
    //#endregion
}
