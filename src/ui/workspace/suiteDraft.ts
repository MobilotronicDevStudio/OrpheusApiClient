import { reactive } from 'vue';
import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon';
import {
    InvariantSuite, SUITE_LIMITS,
    type InputGenerator, type InputGeneratorKind, type SuiteAction, type SuiteInput, type SuitePool, type SuiteRule, type SuiteSettings, type SuiteStepRef,
} from '@shared/models/api/invariantSuite';
import { InvariantCommon } from '@shared/invariants/invariantCommon';
import { VariableFlow } from '@shared/api/variableFlow';
import type { PlanTarget } from './planDraft';

/** A suite as its tab edits it. Edits reach the suite only on save; saved failures are kept apart. */
export interface SuiteForm {
    name: string;
    description: string;
    actions: SuiteAction[];
    setup: SuiteStepRef[];
    inputs: SuiteInput[];
    pools: SuitePool[];
    rules: SuiteRule[];
    noServerErrors: boolean;
    settings: SuiteSettings;
}

export type SuiteList = 'actions' | 'setup';

/** Where a variable a request uses gets its value from. */
export type VariableSource =
    | { name: string; kind: 'input'; index: number }
    | { name: string; kind: 'set'; by: string[] }
    | { name: string; kind: 'known' }
    | { name: string; kind: 'missing' };

/** A listed request as the editor shows it, with the variables it needs and sets. */
export interface SuiteRefView {
    ref: SuiteStepRef | SuiteAction;
    name: string;
    /** Where the request sits, as folder names joined; empty at the root. */
    location: string;
    broken: boolean;
    uses: string[];
    sets: string[];
}

export type SuiteNameProblem = 'empty' | 'taken';

export interface SuiteDraftOptions {
    collection: ApiCollection;
    suite: InvariantSuite;
}

export class SuiteDraft {
    //#region private
    private readonly collection: ApiCollection;
    private readonly suite: InvariantSuite;
    private readonly state = reactive({ form: null as unknown as SuiteForm, savedSnapshot: '' });

    private initialize(): void {
        this.state.form = SuiteDraft.formOf(this.suite);
        this.state.savedSnapshot = SuiteDraft.snapshot(this.state.form);
    }

    private static formOf(suite: InvariantSuite): SuiteForm {
        const json = suite.toJSON();
        return {
            name: suite.Name,
            description: suite.Description,
            actions: json.Actions,
            setup: json.Setup,
            inputs: json.Inputs,
            pools: json.Pools,
            rules: json.Rules,
            noServerErrors: suite.NoServerErrors,
            settings: json.Settings,
        };
    }

    private static snapshot(form: SuiteForm): string {
        return JSON.stringify(form);
    }

    private static clamp(value: number, limits: { min: number; max: number }): number {
        return Math.min(limits.max, Math.max(limits.min, Math.round(Number.isFinite(value) ? value : limits.min)));
    }

    private requestOf(id: string): ApiRequest | undefined {
        return CollectionTreeCommon.findRequestById(this.collection, id)?.request;
    }

    /** Every request the suite lists, as edited. */
    private listedRequests(): ApiRequest[] {
        const form = this.state.form;
        const ids = new Set([...form.setup, ...form.actions, ...form.rules.flatMap(rule => rule.Reads)].map(ref => ref.RequestId));
        return [...ids].map(id => this.requestOf(id)).filter((request): request is ApiRequest => !!request);
    }

    /** Writes the form onto a suite, each request labelled with its current name for if it goes. */
    private writeTo(suite: InvariantSuite): void {
        const form = this.state.form;
        const named = <T extends SuiteStepRef>(ref: T): T => {
            const name = this.requestOf(ref.RequestId)?.Name;
            return { ...ref, ...(name ? { Name: name } : {}) };
        };
        const copy = InvariantSuite.fromObject(JSON.parse(JSON.stringify({
            Id: suite.Id,
            Name: form.name.trim(),
            Description: form.description,
            Actions: form.actions.map(named),
            Setup: form.setup.map(named),
            Inputs: form.inputs,
            Pools: form.pools.map(pool => ({ ...pool, Variables: pool.Variables.map(name => name.trim()).filter(Boolean) })),
            Rules: form.rules.map(rule => ({ ...rule, Name: rule.Name.trim(), Reads: rule.Reads.map(named) })),
            NoServerErrors: form.noServerErrors,
            Settings: form.settings,
        })))!;
        suite.Name = copy.Name;
        suite.Description = copy.Description;
        suite.Actions = copy.Actions;
        suite.Setup = copy.Setup;
        suite.Inputs = copy.Inputs;
        suite.Pools = copy.Pools;
        suite.Rules = copy.Rules;
        suite.NoServerErrors = copy.NoServerErrors;
        suite.Settings = copy.Settings;
    }

    private viewOf(ref: SuiteStepRef | SuiteAction): SuiteRefView {
        const found = CollectionTreeCommon.findRequestById(this.collection, ref.RequestId);
        if (!found) return { ref, name: ref.Name ?? '', location: '', broken: true, uses: [], sets: [] };
        const flow = VariableFlow.of(found.request);
        return {
            ref,
            name: found.request.Name,
            location: found.folders.map(folder => folder.Name).join(' / '),
            broken: false,
            uses: flow.uses,
            sets: flow.sets.map(write => write.name),
        };
    }

    /** The requests the targets name, those in checked folders included. */
    private idsOf(targets: PlanTarget[]): string[] {
        return targets.flatMap(target => target.kind === 'request'
            ? [target.id]
            : (() => {
                const folder = CollectionTreeCommon.findFolderById(this.collection, target.id)?.folder;
                return folder ? CollectionTreeCommon.requestsUnder(folder).map(request => request.Id) : [];
            })());
    }

    /** Drops the pools no input takes values from: the editor shows a pool only through its inputs. */
    private prunePools(): void {
        const used = new Set(this.state.form.inputs.flatMap(input => input.Generator.Kind === 'fromPool' ? [input.Generator.Pool] : []));
        this.state.form.pools = this.state.form.pools.filter(pool => used.has(pool.Name));
    }

    /** The pool that collects the variable, added when none does. */
    private poolFor(variable: string): string {
        const pools = this.state.form.pools;
        const found = pools.find(pool => pool.Variables.includes(variable));
        if (found) return found.Name;
        let name = variable;
        for (let n = 2; pools.some(pool => pool.Name === name); n++) name = `${variable}${n}`;
        pools.push({ Name: name, Variables: [variable] });
        return name;
    }

    private static defaultGenerator(kind: InputGeneratorKind, pools: SuitePool[]): InputGenerator {
        switch (kind) {
            case 'integer': return { Kind: 'integer', Min: 0, Max: 100 };
            case 'decimal': return { Kind: 'decimal', Min: 0, Max: 100, Places: 2 };
            case 'string': return { Kind: 'string', MaxLength: 20 };
            case 'oneOf': return { Kind: 'oneOf', Values: [''] };
            case 'boolean': return { Kind: 'boolean' };
            case 'fromPool': return { Kind: 'fromPool', Pool: pools[0]?.Name ?? '' };
        }
    }
    //#endregion

    //#region constructor
    constructor(options: SuiteDraftOptions) {
        this.collection = options.collection;
        this.suite = options.suite;
        this.initialize();
    }
    //#endregion

    //#region public
    public get form(): SuiteForm { return this.state.form; }

    public get isDirty(): boolean {
        return SuiteDraft.snapshot(this.state.form) !== this.state.savedSnapshot;
    }

    /** What stops the suite as edited from running, in words; empty when it can run. */
    public get problems(): string[] {
        const unsaved = this.state.form.inputs.flatMap(input => {
            const generator = input.Generator;
            if (generator.Kind === 'oneOf' && !generator.Values.length) return [`The input "${input.Name}" has no values to pick from.`];
            if (generator.Kind === 'fromPool' && !generator.Pool) return [`The input "${input.Name}" needs a variable a step sets earlier.`];
            return [];
        });
        return [...unsaved, ...InvariantCommon.problems(this.collection, this.toSuite())];
    }

    public get ruleNames(): string[] {
        return this.state.form.rules.map(rule => rule.Name);
    }

    public ruleOf(id: string): SuiteRule | undefined {
        return this.state.form.rules.find(rule => rule.Id === id);
    }

    /** The variables the listed requests' scripts set, which pools can collect. */
    public get producedVariables(): string[] {
        return [...new Set(this.listedRequests().flatMap(request => VariableFlow.of(request).sets.map(write => write.name)))];
    }

    public refViews(list: SuiteList): SuiteRefView[] {
        return this.state.form[list].map(ref => this.viewOf(ref));
    }

    public readViews(ruleId: string): SuiteRefView[] {
        return this.ruleOf(ruleId)?.Reads.map(ref => this.viewOf(ref)) ?? [];
    }

    /**
     * Where each variable the request uses gets its value: an input, a request
     * of the suite whose script sets it, the known variables, or nowhere.
     */
    public variableSources(requestId: string, known: Iterable<string>): VariableSource[] {
        const request = this.requestOf(requestId);
        if (!request) return [];
        const knownNames = new Set(known);
        const setters = this.listedRequests().filter(other => other.Id !== requestId);
        return VariableFlow.of(request).uses.map((name): VariableSource => {
            const index = this.state.form.inputs.findIndex(input => input.Name === name);
            if (index >= 0) return { name, kind: 'input', index };
            const by = setters.filter(other => VariableFlow.of(other).sets.some(write => write.name === name)).map(other => other.Name);
            if (by.length) return { name, kind: 'set', by };
            return knownNames.has(name) ? { name, kind: 'known' } : { name, kind: 'missing' };
        });
    }

    /** The inputs no action uses, such as those only a setup request needs. */
    public get otherInputs(): number[] {
        const used = new Set(this.state.form.actions.flatMap(action => {
            const request = this.requestOf(action.RequestId);
            return request ? VariableFlow.of(request).uses : [];
        }));
        return this.state.form.inputs.flatMap((input, index) => used.has(input.Name) ? [] : [index]);
    }

    /** Adds the requests, those in checked folders included, skipping ones the list has. */
    public addRequests(list: SuiteList, targets: PlanTarget[]): void {
        const ids = this.idsOf(targets);
        const refs = this.state.form[list] as SuiteStepRef[];
        for (const id of ids) {
            if (refs.some(ref => ref.RequestId === id)) continue;
            const name = this.requestOf(id)?.Name;
            refs.push(list === 'actions' ? InvariantSuite.newAction(id, name) : InvariantSuite.newStepRef(id, name));
        }
    }

    public removeRef(list: SuiteList, index: number): void {
        this.state.form[list].splice(index, 1);
    }

    /** Moves a request to another position; out-of-range positions are clamped. */
    public moveRef(list: SuiteList, from: number, to: number): void {
        const refs = this.state.form[list] as SuiteStepRef[];
        if (from < 0 || from >= refs.length) return;
        const target = Math.min(Math.max(to, 0), refs.length - 1);
        if (target === from) return;
        const [ref] = refs.splice(from, 1);
        refs.splice(target, 0, ref);
    }

    /** How often the action is picked, as a whole percentage of all actions' weight. */
    public actionShare(index: number): number {
        const actions = this.state.form.actions;
        const total = actions.reduce((sum, action) => sum + action.Weight, 0);
        return total ? Math.round((actions[index]?.Weight ?? 0) * 100 / total) : 0;
    }

    public setWeight(index: number, weight: number): void {
        const action = this.state.form.actions[index];
        if (action) action.Weight = SuiteDraft.clamp(weight, SUITE_LIMITS.weight);
    }

    /** Why an input can't have the name, ignoring case; null when it can. */
    public inputProblem(name: string, except?: number): SuiteNameProblem | null {
        const trimmed = name.trim();
        if (!trimmed) return 'empty';
        return this.state.form.inputs.some((input, index) => index !== except && input.Name === trimmed) ? 'taken' : null;
    }

    /** Adds an input, unless the name can't be used. */
    public addInput(name: string, kind: InputGeneratorKind = 'integer'): boolean {
        if (this.inputProblem(name)) return false;
        this.state.form.inputs.push({ Name: name.trim(), Generator: SuiteDraft.defaultGenerator('integer', []) });
        this.setGeneratorKind(this.state.form.inputs.length - 1, kind);
        return true;
    }

    public removeInput(index: number): void {
        this.state.form.inputs.splice(index, 1);
        this.prunePools();
    }

    /** The variables whose earlier values the input takes, empty unless it takes them from a pool. */
    public poolVariablesOf(index: number): string[] {
        const generator = this.state.form.inputs[index]?.Generator;
        if (generator?.Kind !== 'fromPool') return [];
        return this.state.form.pools.find(pool => pool.Name === generator.Pool)?.Variables ?? [];
    }

    /** Makes the input take a value a step set earlier for the variable. */
    public takeFromVariable(index: number, variable: string): void {
        const input = this.state.form.inputs[index];
        if (!input || !variable.trim()) return;
        input.Generator = { Kind: 'fromPool', Pool: this.poolFor(variable.trim()) };
        this.prunePools();
    }

    /** Why a rule can't have the name, ignoring case; null when it can. */
    public ruleProblem(name: string, exceptId?: string): SuiteNameProblem | null {
        const trimmed = name.trim().toLowerCase();
        if (!trimmed) return 'empty';
        return this.state.form.rules.some(rule => rule.Id !== exceptId && rule.Name.trim().toLowerCase() === trimmed) ? 'taken' : null;
    }

    /** Adds a rule with a name no other rule has, and returns it. */
    public addRule(name: string): SuiteRule {
        let unique = name;
        for (let n = 2; this.ruleProblem(unique); n++) unique = `${name} ${n}`;
        this.state.form.rules.push(InvariantSuite.newRule(unique));
        return this.state.form.rules[this.state.form.rules.length - 1];
    }

    public removeRule(id: string): void {
        this.state.form.rules = this.state.form.rules.filter(rule => rule.Id !== id);
    }

    /** Adds the requests to what the rule reads, skipping ones it reads already. */
    public addReads(ruleId: string, targets: PlanTarget[]): void {
        const rule = this.ruleOf(ruleId);
        if (!rule) return;
        for (const id of this.idsOf(targets)) {
            if (!rule.Reads.some(ref => ref.RequestId === id)) rule.Reads.push(InvariantSuite.newStepRef(id, this.requestOf(id)?.Name));
        }
    }

    public removeRead(ruleId: string, index: number): void {
        this.ruleOf(ruleId)?.Reads.splice(index, 1);
    }

    /** Moves one of what the rule reads to another position; out-of-range positions are clamped. */
    public moveRead(ruleId: string, from: number, to: number): void {
        const reads = this.ruleOf(ruleId)?.Reads;
        if (!reads || from < 0 || from >= reads.length) return;
        const target = Math.min(Math.max(to, 0), reads.length - 1);
        if (target === from) return;
        const [ref] = reads.splice(from, 1);
        reads.splice(target, 0, ref);
    }

    /** Switches an input to another kind of generator, with that kind's defaults. */
    public setGeneratorKind(index: number, kind: InputGeneratorKind): void {
        const input = this.state.form.inputs[index];
        if (!input || input.Generator.Kind === kind) return;
        if (kind === 'fromPool' && !this.state.form.pools.length && this.producedVariables.length) {
            this.takeFromVariable(index, this.producedVariables[0]);
            return;
        }
        input.Generator = SuiteDraft.defaultGenerator(kind, this.state.form.pools);
        this.prunePools();
    }

    /** The suite as edited, unsaved edits, the saved failures and its review state included, as a run takes it. */
    public toSuite(): InvariantSuite {
        const suite = new InvariantSuite(this.suite.Name, this.suite.Id);
        this.writeTo(suite);
        suite.SavedFailures = JSON.parse(JSON.stringify(this.suite.SavedFailures));
        // Unreviewed rules run without secrets, so the run must know.
        suite.AssistantEdited = this.suite.AssistantEdited;
        return suite;
    }

    /** Writes the edits onto the suite; persisting the collection is left to the caller. */
    public save(): void {
        this.writeTo(this.suite);
        this.initialize();
    }

    /** Rereads a suite without edits, after a change made elsewhere. */
    public reload(): void {
        if (this.isDirty) return;
        this.initialize();
    }

    /** Takes the suite's new name as saved, keeping any other edits. */
    public adoptName(): void {
        const saved = JSON.parse(this.state.savedSnapshot) as SuiteForm;
        saved.name = this.suite.Name;
        this.state.form.name = this.suite.Name;
        this.state.savedSnapshot = SuiteDraft.snapshot(saved);
    }
    //#endregion
}
