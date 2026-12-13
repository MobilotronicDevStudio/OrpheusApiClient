/**
 * Invariant testing: sends random sequences of a collection's requests and
 * checks a suite's rules after every step. When a rule breaks, the sequence
 * is cut down to the shortest one that still breaks it, and replayed to see
 * whether it does so every time.
 *
 * Like the collection runner, this needs neither Electron nor a window, so
 * the command line runs it too.
 */

import { ApiRequest } from '../../shared/models/api/apiRequest';
import type { ApiEnvironment } from '../../shared/models/api/apiEnvironment';
import { ApiCollection, type ApiCollectionFolder } from '../../shared/models/api/apiCollection';
import { ApiRequestRunner, type ApiResponse, type OutgoingRequest, type RunOptions } from '../../shared/api/apiRequestRunner';
import { Dictionary } from '../../shared/common/dictionary';
import { CookieJar } from '../../shared/api/cookieJar';
import { blockedMessage, inspectEgress } from '../../shared/assistant/egressGuard';
import { Sanitizer, isSensitiveHeader, secretsFromVariables, type SecretValue } from '../../shared/assistant/sanitizer';
import { HiddenSecrets } from '../../shared/scripting/hiddenSecrets';
import { SeededRandom } from '../../shared/common/seededRandom';
import { CollectionTreeCommon } from '../../shared/models/api/collectionTreeCommon';
import type { InvariantSuite, SuiteInput, SuiteRule, SuiteStepRef, TraceInput, TraceStep } from '../../shared/models/api/invariantSuite';
import { VariableFlow } from '../../shared/api/variableFlow';
import { InputGenerators } from '../../shared/invariants/inputGenerators';
import { InvariantCommon, NO_SERVER_ERRORS_RULE } from '../../shared/invariants/invariantCommon';
import { DEFAULT_SHRINK_ATTEMPTS, SequenceShrinker } from '../../shared/invariants/sequenceShrinker';
import type { ExplorationProbe, ScriptJob } from '../../shared/scripting/scriptContext';
import type {
    ExplorationFailure,
    ExplorationOptions,
    ExplorationPhase,
    ExplorationProgress,
    ExplorationResult,
    ExplorationStepReport,
    ReplayedFailure,
} from '../../shared/types/explorationTypes';
import type { RunEngine } from './collectionRunner';

export type ExplorationProgressCallback = (progress: ExplorationProgress) => void;

export const NOT_ALLOWED_MESSAGE = "The environment doesn't allow exploration. Exploring sends many random requests, and some of them change data.";
const CONFIRMATIONS = 3;
/** How often a step picks a value it already picked for another input from the same pool. */
const SAME_VALUE_RATE = 0.2;
const PROGRESS_INTERVAL_MS = 100;
/** Responses kept in a report are cut at this many characters of JSON. */
const REPORT_DATA_LIMIT = 4_000;

/** A run's own error: the suite or the egress check won't let it go on. */
class ExplorationError extends Error {}

interface PoolEntry {
    value: unknown;
    step: number;
    variable: string;
}

interface Broken {
    rule: string;
    message: string;
}

interface SequenceOutcome {
    steps: TraceStep[];
    report: ExplorationStepReport[];
    broken?: Broken;
    /** A replayed step referred to a value its producer didn't produce this time. */
    invalid?: boolean;
}

/** Where a sequence is going: made up as it goes, or replayed from a trace. */
type SequenceSource = { kind: 'explore'; random: SeededRandom; length: number } | { kind: 'replay'; steps: TraceStep[] };

/**
 * The state of one sequence. Each starts from a fresh copy of the variables
 * and an empty cookie jar, so sequences never leak into each other, and
 * nothing a script sets reaches the user's environment or collection.
 */
class SequenceState {
    public readonly environment: ApiEnvironment | undefined;
    /** The collection's variables for this sequence. */
    public readonly collectionVariables = new Dictionary<string, any>();
    public readonly globals = new Dictionary<string, any>();
    public readonly chained = new Dictionary<string, unknown>();
    public readonly cookieJar = CookieJar.fromObject({ Cookies: [] });
    public readonly pools = new Map<string, PoolEntry[]>();
    /** What each step produced, by step id, so replays can find it again. */
    public readonly produced = new Map<number, Record<string, unknown>>();
    /** What each rule keeps track of, by rule id, for the sequence. */
    public readonly models = new Map<string, Record<string, unknown>>();

    constructor(environment: ApiEnvironment | undefined, collectionVariables: Record<string, any>, globals: Record<string, unknown>) {
        this.environment = environment?.clone();
        for (const [key, value] of Object.entries(collectionVariables)) this.collectionVariables.set(key, structuredClone(value));
        for (const [key, value] of Object.entries(globals)) this.globals.set(key, value);
    }

    public valueOf(request: ApiRequest, name: string): unknown {
        return request.Variables.get(name) ?? this.environment?.Variables.get(name) ?? this.collectionVariables.get(name) ?? this.globals.get(name);
    }
}

interface ExplorationInit {
    collection: ApiCollection;
    environment: ApiEnvironment | undefined;
    suite: InvariantSuite;
    options: ExplorationOptions;
    engine: RunEngine;
    onProgress?: ExplorationProgressCallback;
    signal?: AbortSignal;
}

class Exploration {
    //#region private
    private readonly collection: ApiCollection;
    private readonly environment: ApiEnvironment | undefined;
    private readonly suite: InvariantSuite;
    private readonly options: ExplorationOptions;
    private readonly engine: RunEngine;
    private readonly onProgress: ExplorationProgressCallback | undefined;
    private readonly signal: AbortSignal | undefined;
    private readonly runner: ApiRequestRunner;
    /** A copy of the collection whose variables each sequence swaps for its own. */
    private readonly sending: ApiCollection;
    /** The collection's variables as they were, so every sequence starts from them. */
    private readonly startingVariables: Record<string, any>;
    private readonly uses = new Map<string, Set<string>>();
    private readonly inputs = new Map<string, SuiteInput>();
    private readonly poolOfVariable = new Map<string, string>();
    private beforeSend: ((request: OutgoingRequest) => string | void) | undefined;
    private settings!: ReturnType<typeof InvariantCommon.settingsFor>;
    private phase: ExplorationPhase = 'replaying';
    private calls = 0;
    private exploringCalls = 0;
    private sequences = 0;
    private rulesChecked = 0;
    private lastProgress = 0;

    private initialize(): void {
        this.settings = InvariantCommon.settingsFor(this.suite, this.options);
        for (const input of this.suite.Inputs) this.inputs.set(input.Name, input);
        for (const pool of this.suite.Pools) for (const variable of pool.Variables) this.poolOfVariable.set(variable, pool.Name);
        this.beforeSend = this.egressCheck();
    }

    private egressCheck(): ((request: OutgoingRequest) => string | void) | undefined {
        const egress = this.options.egress;
        if (!egress) return undefined;
        const allowed = new Set(egress.allowedOrigins);
        const sanitizer = new Sanitizer(egress.secrets);
        return request => {
            const inspection = inspectEgress(request, allowed, sanitizer);
            return inspection.known ? undefined : blockedMessage(inspection);
        };
    }

    private get stopped(): boolean {
        return this.signal?.aborted === true;
    }

    private progress(force = false): void {
        const now = Date.now();
        if (!force && now - this.lastProgress < PROGRESS_INTERVAL_MS) return;
        this.lastProgress = now;
        this.onProgress?.({
            ...(this.options.runId ? { runId: this.options.runId } : {}),
            phase: this.phase,
            calls: this.calls,
            budget: this.settings.budget,
            sequences: this.sequences,
            rulesChecked: this.rulesChecked,
        });
    }

    private enter(phase: ExplorationPhase): void {
        this.phase = phase;
        this.progress(true);
    }

    /** @throws {ExplorationError} when the request is no longer in the collection. */
    private located(requestId: string): { request: ApiRequest; folders: ApiCollectionFolder[] } {
        const found = CollectionTreeCommon.findRequestById(this.collection, requestId);
        if (!found) throw new ExplorationError(`A request of the suite (${requestId}) is no longer in the collection.`);
        return { request: ApiRequest.fromObject(found.request.toJSON()), folders: found.folders };
    }

    /** The suite inputs a request uses. */
    private inputsOf(requestId: string): SuiteInput[] {
        let used = this.uses.get(requestId);
        if (!used) {
            const found = CollectionTreeCommon.findRequestById(this.collection, requestId);
            used = new Set(found ? VariableFlow.of(found.request).uses : []);
            this.uses.set(requestId, used);
        }
        return [...used].map(name => this.inputs.get(name)).filter((input): input is SuiteInput => !!input);
    }

    /** Whether every pool the action takes values from has one. */
    private canRun(requestId: string, state: SequenceState): boolean {
        return this.inputsOf(requestId).every(input => input.Generator.Kind !== 'fromPool' || !!state.pools.get(input.Generator.Pool)?.length);
    }

    private makeInputs(requestId: string, state: SequenceState, random: SeededRandom): Record<string, TraceInput> {
        const inputs: Record<string, TraceInput> = {};
        const picked = new Map<string, PoolEntry[]>();
        for (const input of this.inputsOf(requestId)) {
            const generator = input.Generator;
            if (generator.Kind !== 'fromPool') {
                inputs[input.Name] = { Value: InputGenerators.generate(generator, random, this.settings.inRangeOnly) };
                continue;
            }
            const already = picked.get(generator.Pool) ?? [];
            const entry = already.length && random.chance(SAME_VALUE_RATE)
                ? random.pick(already)
                : random.pick(state.pools.get(generator.Pool)!);
            picked.set(generator.Pool, [...already, entry]);
            inputs[input.Name] = { Pool: generator.Pool, FromStep: entry.step, Variable: entry.variable };
        }
        return inputs;
    }

    /** The values recorded inputs stand for in this sequence; undefined when a producer didn't produce. */
    private valuesOf(inputs: Record<string, TraceInput>, state: SequenceState): Record<string, unknown> | undefined {
        const values: Record<string, unknown> = {};
        for (const [name, input] of Object.entries(inputs)) {
            if ('Value' in input) {
                values[name] = input.Value;
                continue;
            }
            const produced = state.produced.get(input.FromStep);
            if (!produced || !(input.Variable in produced)) return undefined;
            values[name] = produced[input.Variable];
        }
        return values;
    }

    private runOptions(folders: ApiCollectionFolder[], state: SequenceState): RunOptions {
        this.sending.Variables = state.collectionVariables;
        return {
            collection: this.sending,
            folderPath: folders,
            globals: state.globals,
            cookieJar: state.cookieJar,
            beforeSend: this.beforeSend,
            oauth: this.engine.oauth,
            secrets: this.options.egress?.secrets,
        };
    }

    /**
     * A fresh copy of the request with the sequence's chained variables, and
     * the step's input values on top.
     */
    private prepare(requestId: string, values: Record<string, unknown>, state: SequenceState): { request: ApiRequest; folders: ApiCollectionFolder[] } {
        const prepared = this.located(requestId);
        state.chained.forEach((key, value) => {
            if (!prepared.request.Variables.has(key)) prepared.request.Variables.set(key, value);
        });
        for (const [name, value] of Object.entries(values)) prepared.request.Variables.set(name, value);
        return prepared;
    }

    /**
     * Sends a prepared request.
     *
     * @throws {ExplorationError} when the egress check blocks it.
     */
    private async send(
        { request, folders }: { request: ApiRequest; folders: ApiCollectionFolder[] },
        state: SequenceState,
        chain: boolean,
    ): Promise<{ request: ApiRequest; response: ApiResponse; durationMs: number }> {
        const t0 = performance.now();
        const response = await this.runner.run(request, state.environment, this.runOptions(folders, state));
        const durationMs = performance.now() - t0;
        this.calls++;
        if (this.phase === 'exploring') this.exploringCalls++;
        if (response.blocked) throw new ExplorationError(response.error ?? 'A request was blocked.');
        if (chain && response.testScriptResult) request.Variables.forEach((key, value) => state.chained.set(key, value));
        this.progress();
        return { request, response, durationMs };
    }

    /** Adds what the step's scripts set to the pools, when they set a pool's variable. */
    private harvest(step: TraceStep, before: Map<string, unknown>, request: ApiRequest, state: SequenceState): void {
        const produced: Record<string, unknown> = {};
        for (const [variable, pool] of this.poolOfVariable) {
            const value = state.valueOf(request, variable);
            if (value === undefined || Object.is(value, before.get(variable)) || JSON.stringify(value) === JSON.stringify(before.get(variable))) continue;
            produced[variable] = value;
            const entries = state.pools.get(pool) ?? [];
            if (!entries.some(entry => JSON.stringify(entry.value) === JSON.stringify(value))) entries.push({ value, step: step.Id, variable });
            state.pools.set(pool, entries);
        }
        state.produced.set(step.Id, produced);
    }

    private async probe(state: SequenceState): Promise<{ results: Record<string, ExplorationProbe>; report: NonNullable<ExplorationStepReport['probes']>; broken?: Broken }> {
        const results: Record<string, ExplorationProbe> = {};
        const report: NonNullable<ExplorationStepReport['probes']> = [];
        let broken: Broken | undefined;
        for (const probe of this.suite.Probes) {
            const { request, response } = await this.send(this.prepare(probe.RequestId, {}, state), state, false);
            const name = request.Name || probe.Name || probe.RequestId;
            results[name] = { status: response.status, data: response.data };
            report.push({ name, status: response.status, data: Exploration.trimmed(response.data) });
            broken ??= this.serverError(name, response);
        }
        return { results, report, broken };
    }

    private serverError(name: string, response: ApiResponse): Broken | undefined {
        if (!this.suite.NoServerErrors) return undefined;
        if (response.status >= 500) return { rule: NO_SERVER_ERRORS_RULE, message: `${name} answered ${response.status} ${response.statusText}`.trim() };
        if (response.status === 0 && !response.canceled) return { rule: NO_SERVER_ERRORS_RULE, message: `${name} failed: ${response.error ?? 'no response'}` };
        return undefined;
    }

    /**
     * Runs each of the suite's rules after a step, in their order, each seeing only
     * the requests it reads and keeping its own model; the first broken one is reported.
     *
     * @throws {ExplorationError} when a rule's code itself fails, rather than the rule breaking.
     */
    private async checkRules(
        index: number,
        name: string,
        values: Record<string, unknown>,
        request: ApiRequest,
        response: ApiResponse,
        probes: Record<string, ExplorationProbe>,
        state: SequenceState,
    ): Promise<Broken | undefined> {
        for (const rule of this.suite.Rules) {
            if (!rule.Code.trim()) continue;
            const reads = Object.fromEntries(rule.Reads
                .map(ref => CollectionTreeCommon.findRequestById(this.collection, ref.RequestId)?.request.Name || ref.Name || ref.RequestId)
                .filter(name => name in probes)
                .map(name => [name, probes[name]]));
            const broken = await this.checkRule(rule, index, name, values, request, response, reads, state);
            if (broken) return broken;
        }
        return undefined;
    }

    /** @throws {ExplorationError} when the rule's code fails, rather than the rule breaking. */
    private async checkRule(
        rule: SuiteRule,
        index: number,
        name: string,
        values: Record<string, unknown>,
        request: ApiRequest,
        response: ApiResponse,
        probes: Record<string, ExplorationProbe>,
        state: SequenceState,
    ): Promise<Broken | undefined> {
        const sent = response.resolvedRequest ?? { url: request.URL, method: request.Verb, headers: {} };
        const job: ScriptJob = {
            script: InvariantCommon.scriptOf(rule),
            request: { url: sent.url, method: sent.method, headers: { ...sent.headers }, ...(sent.body !== undefined ? { body: sent.body } : {}) },
            response: { status: response.status, statusText: response.statusText, data: response.data, headers: response.headers, durationMs: response.durationMs },
            variables: {
                request: { ...request.Variables.items },
                environment: { ...(state.environment?.Variables.items ?? {}) },
                collection: { ...state.collectionVariables.items },
                globals: { ...state.globals.items },
            },
            exploration: {
                step: { index, action: name, inputs: values, response: { status: response.status, data: response.data } },
                probes,
                model: state.models.get(rule.Id) ?? {},
            },
        };
        const { result, model } = await this.engine.scripts.run(this.withoutSecrets(job));
        if (model) state.models.set(rule.Id, model);
        this.rulesChecked += result.tests.length;
        const failed = result.tests.find(test => !test.passed);
        if (failed) return { rule: failed.name, message: failed.error ?? 'The rule broke.' };
        if (result.error) {
            const at = result.errorLine ? ` (line ${result.errorLine})` : '';
            throw new ExplorationError(`The code of the rule "${rule.Name}" failed: ${result.error}${at}`);
        }
        return undefined;
    }

    /**
     * The rules job as an unreviewed suite's rules may see it. The assistant
     * wrote them, and a rule could re-encode a secret into its failure
     * message, which the assistant reads: so, like the scripts of an
     * unreviewed request, they never see the values.
     */
    private withoutSecrets(job: ScriptJob): ScriptJob {
        if (!this.suite.AssistantEdited || !job.exploration) return job;
        const isSecret = (scope: string, name: string) =>
            scope === 'environment' ? !!this.environment?.isSecret(name)
            : scope === 'collection' ? this.collection.isSecret(name)
            : false;
        const headerSecrets = Object.entries(job.request.headers).filter(([name]) => isSensitiveHeader(name)).flatMap(([name, value]) => {
            const credentials = /^[A-Za-z]+ (.+)$/.exec(value)?.[1];
            return credentials ? [{ name, value }, { name, value: credentials }] : [{ name, value }];
        });
        const secrets: SecretValue[] = [
            ...(this.options.egress?.secrets ?? []),
            ...Object.entries(job.variables).flatMap(([scope, values]) =>
                secretsFromVariables(Object.entries(values ?? {}).map(([name, value]) => ({ name, value, secret: isSecret(scope, name) })))),
            ...headerSecrets,
        ];
        const hidden = new HiddenSecrets(secrets, isSecret);
        const shown = (status: number, data: unknown) => hidden.response({ status, statusText: '', data, headers: {} }).data;
        const { step, probes } = job.exploration;
        return {
            ...job,
            request: hidden.request(job.request),
            ...(job.response ? { response: hidden.response(job.response) } : {}),
            variables: hidden.variables(job.variables),
            exploration: {
                ...job.exploration,
                step: { ...step, inputs: hidden.value(step.inputs) as Record<string, unknown>, response: { status: step.response.status, data: shown(step.response.status, step.response.data) } },
                probes: Object.fromEntries(Object.entries(probes).map(([name, probe]) => [name, { status: probe.status, data: shown(probe.status, probe.data) }])),
            },
        };
    }

    private static trimmed(data: unknown): unknown {
        if (data === undefined) return undefined;
        const text = typeof data === 'string' ? data : JSON.stringify(data);
        if (text === undefined || text.length <= REPORT_DATA_LIMIT) return data;
        return `${text.slice(0, REPORT_DATA_LIMIT)}…`;
    }

    private reportOf(step: TraceStep, values: Record<string, unknown>, request: ApiRequest, response: ApiResponse, durationMs: number): ExplorationStepReport {
        return {
            id: step.Id,
            kind: step.Kind,
            name: step.Name,
            requestId: step.RequestId,
            inputs: values,
            method: response.resolvedRequest?.method ?? request.Verb,
            url: response.resolvedRequest?.url ?? request.URL,
            status: response.status,
            statusText: response.statusText,
            ...(response.error ? { error: response.error } : {}),
            durationMs,
            data: Exploration.trimmed(response.data),
        };
    }

    private setupSteps(): TraceStep[] {
        return this.suite.Setup.map((ref: SuiteStepRef, index) => ({
            Id: index,
            Kind: 'setup' as const,
            RequestId: ref.RequestId,
            Name: ref.Name ?? '',
            Inputs: {},
        }));
    }

    private budgetLeft(): boolean {
        return this.phase !== 'exploring' || this.exploringCalls < this.settings.budget;
    }

    /** The next step of an explored sequence, or null when it should end. */
    private nextStep(source: Extract<SequenceSource, { kind: 'explore' }>, state: SequenceState, id: number): TraceStep | null {
        const runnable = this.suite.Actions.filter(action => action.Weight > 0 && this.canRun(action.RequestId, state));
        const action = source.random.weighted(runnable, candidate => candidate.Weight);
        if (!action) return null;
        const name = CollectionTreeCommon.findRequestById(this.collection, action.RequestId)?.request.Name || action.Name || '';
        return { Id: id, Kind: 'action', RequestId: action.RequestId, Name: name, Inputs: this.makeInputs(action.RequestId, state, source.random) };
    }

    /** Runs one sequence, made up as it goes or replayed, up to the step where a rule breaks. */
    private async sequence(source: SequenceSource): Promise<SequenceOutcome> {
        const state = new SequenceState(this.environment, this.startingVariables, this.options.globals ?? {});
        const planned = source.kind === 'replay' ? source.steps : this.setupSteps();
        const steps: TraceStep[] = [];
        const report: ExplorationStepReport[] = [];
        let actions = 0;

        for (let position = 0; ; position++) {
            if (this.stopped || !this.budgetLeft()) break;
            let step: TraceStep | null = planned[position] ?? null;
            if (!step && source.kind === 'explore' && actions < source.length) step = this.nextStep(source, state, position);
            if (!step) break;

            const values = this.valuesOf(step.Inputs, state);
            if (!values) return { steps, report, invalid: true };

            const prepared = this.prepare(step.RequestId, values, state);
            const before = new Map<string, unknown>();
            for (const variable of this.poolOfVariable.keys()) before.set(variable, state.valueOf(prepared.request, variable));

            const { request, response, durationMs } = await this.send(prepared, state, true);
            steps.push(step);
            const stepReport = this.reportOf(step, values, request, response, durationMs);
            report.push(stepReport);
            this.harvest(step, before, request, state);
            if (step.Kind === 'setup') continue;

            actions++;
            const own = this.serverError(step.Name, response);
            const probed = await this.probe(state);
            stepReport.probes = probed.report;
            const broken = own ?? probed.broken
                ?? await this.checkRules(actions, step.Name, values, request, response, probed.results, state);
            if (this.suite.NoServerErrors) this.rulesChecked++;
            if (broken) return { steps, report, broken };
        }
        return { steps, report };
    }

    private async replaySaved(): Promise<ReplayedFailure[]> {
        const replayed: ReplayedFailure[] = [];
        if (!this.suite.SavedFailures.length) return replayed;
        this.enter('replaying');
        for (const failure of this.suite.SavedFailures) {
            if (this.stopped) break;
            const outcome = await this.sequence({ kind: 'replay', steps: failure.Steps });
            const stillBroken = outcome.broken?.rule === failure.Rule;
            replayed.push({ id: failure.Id, rule: failure.Rule, stillBroken, ...(stillBroken ? { message: outcome.broken!.message } : {}) });
        }
        return replayed;
    }

    private async explore(): Promise<SequenceOutcome | undefined> {
        this.enter('exploring');
        const random = new SeededRandom(this.settings.seed);
        while (!this.stopped && this.budgetLeft()) {
            const outcome = await this.sequence({ kind: 'explore', random: random.fork(), length: this.settings.stepsPerSequence });
            this.sequences++;
            if (outcome.broken) return outcome;
            if (!outcome.steps.some(step => step.Kind === 'action') && !this.stopped && this.budgetLeft()) {
                throw new ExplorationError('No action could run: each one takes a value from a pool that no setup request fills.');
            }
        }
        return undefined;
    }

    private async shrinkAndConfirm(found: SequenceOutcome): Promise<ExplorationFailure> {
        const rule = found.broken!.rule;
        const breaksAgain = async (steps: TraceStep[]) => {
            const outcome = await this.sequence({ kind: 'replay', steps });
            return outcome.broken?.rule === rule ? outcome : null;
        };

        this.enter('shrinking');
        let last = found;
        const shrunk = await SequenceShrinker.shrink(found.steps, async steps => {
            const outcome = await breaksAgain(steps);
            if (outcome) last = outcome;
            return outcome?.steps ?? null;
        }, { maxAttempts: DEFAULT_SHRINK_ATTEMPTS, stopped: () => this.stopped });

        this.enter('confirming');
        let broke = 0;
        for (let i = 0; i < CONFIRMATIONS && !this.stopped; i++) {
            const outcome = await breaksAgain(shrunk.steps);
            if (outcome) {
                broke++;
                last = outcome;
            }
        }
        return {
            rule,
            message: last.broken!.message,
            steps: shrunk.steps,
            report: last.report,
            originalActions: found.steps.filter(step => step.Kind === 'action').length,
            confirmations: { broke, of: CONFIRMATIONS },
            reproducible: broke === CONFIRMATIONS,
        };
    }
    //#endregion

    //#region constructor
    constructor(init: ExplorationInit) {
        this.collection = init.collection;
        this.environment = init.environment;
        this.suite = init.suite;
        this.options = init.options;
        this.engine = init.engine;
        this.onProgress = init.onProgress;
        this.signal = init.signal;
        this.runner = new ApiRequestRunner(init.engine.requests, init.engine.scripts);
        this.sending = ApiCollection.fromJSON(init.collection.toJSONString());
        this.startingVariables = structuredClone(init.collection.Variables.items);
        this.initialize();
    }
    //#endregion

    //#region public
    public async run(): Promise<ExplorationResult> {
        const t0 = performance.now();
        const result = (outcome: ExplorationResult['outcome'], extra: Partial<ExplorationResult> = {}): ExplorationResult => {
            this.progress(true);
            return {
                suiteId: this.suite.Id,
                suiteName: this.suite.Name,
                collectionName: this.collection.Name,
                seed: this.settings.seed,
                outcome,
                calls: this.calls,
                sequences: this.sequences,
                rulesChecked: this.rulesChecked,
                durationMs: performance.now() - t0,
                replayed: [],
                ...extra,
            };
        };

        if (!this.environment?.AllowExploration && !this.options.overrideEnvironment) return result('error', { error: NOT_ALLOWED_MESSAGE });
        const problems = InvariantCommon.problems(this.collection, this.suite);
        if (problems.length) return result('error', { error: problems.join(' ') });

        let replayed: ReplayedFailure[] = [];
        try {
            replayed = await this.replaySaved();
            if (this.options.replayOnly || this.stopped) {
                return result(this.stopped ? 'stopped' : replayed.some(failure => failure.stillBroken) ? 'broken' : 'passed', { replayed });
            }
            const found = await this.explore();
            if (!found) return result(this.stopped ? 'stopped' : replayed.some(failure => failure.stillBroken) ? 'broken' : 'passed', { replayed });
            const failure = await this.shrinkAndConfirm(found);
            return result('broken', { replayed, failure });
        } catch (error) {
            if (!(error instanceof ExplorationError)) throw error;
            return result('error', { replayed, error: error.message });
        }
    }
    //#endregion
}

/**
 * Explores a suite of the collection. Refuses, without sending anything,
 * unless the environment allows exploration or the options override it.
 * Never throws for a problem with the suite, the rules or a blocked request:
 * those come back as an `error` outcome.
 */
export async function exploreSuite(
    collection: ApiCollection,
    environment: ApiEnvironment | undefined,
    options: ExplorationOptions,
    engine: RunEngine,
    onProgress?: ExplorationProgressCallback,
    signal?: AbortSignal,
): Promise<ExplorationResult> {
    const suite = collection.InvariantSuites.find(candidate => candidate.Id === options.suiteId);
    if (!suite) {
        return {
            suiteId: options.suiteId,
            suiteName: '',
            collectionName: collection.Name,
            seed: 0,
            outcome: 'error',
            calls: 0,
            sequences: 0,
            rulesChecked: 0,
            durationMs: 0,
            replayed: [],
            error: 'The collection has no such suite.',
        };
    }
    return new Exploration({ collection, environment, suite, options, engine, onProgress, signal }).run();
}
