import { IdCommon } from '../../common/idCommon';

/** How a value is made up for one input. */
export type InputGenerator =
    | { Kind: 'integer'; Min: number; Max: number }
    | { Kind: 'decimal'; Min: number; Max: number; Places: number }
    | { Kind: 'string'; MaxLength: number }
    | { Kind: 'oneOf'; Values: unknown[] }
    | { Kind: 'boolean' }
    /** A value an earlier step produced, such as the id of an account it opened. */
    | { Kind: 'fromPool'; Pool: string };

export type InputGeneratorKind = InputGenerator['Kind'];

export interface SuiteInput {
    /** The variable it fills, as used in `{{name}}`. */
    Name: string;
    Generator: InputGenerator;
}

/** Values collected from what steps' scripts set, for later steps to reuse. */
export interface SuitePool {
    Name: string;
    /** A step that sets one of these variables adds its value to the pool. */
    Variables: string[];
}

interface SuiteRequestRef {
    Id: string;
    RequestId: string;
    /** The request's name when last saved, shown once the request is gone. */
    Name?: string;
}

export interface SuiteAction extends SuiteRequestRef {
    /** How often it is picked, relative to the other actions. */
    Weight: number;
}

export type SuiteStepRef = SuiteRequestRef;

/** One rule that must hold after every step, with what it reads and the code that checks it. */
export interface SuiteRule {
    Id: string;
    /** What must be true, in words; a broken rule is reported by it. */
    Name: string;
    /** Requests sent after every step so the rule can see what the server holds. */
    Reads: SuiteStepRef[];
    /** Runs after every step; the rule breaks when it throws or an orpheus.expect fails. */
    Code: string;
}

export type ExplorationPreset = 'quick' | 'ci' | 'deep' | 'custom';

export interface SuiteSettings {
    Preset: ExplorationPreset;
    /** Most requests a run sends, setup and probes included. */
    Budget: number;
    StepsPerSequence: number;
    /** Used when given, and always by the ci preset; otherwise each run picks a new one. */
    Seed?: number;
    /** Makes up only values the inputs allow, leaving out the edge cases just past their bounds. */
    InRangeOnly?: boolean;
    EnvironmentId?: string;
}

/** A recorded input: a value made up for the step, or a reference to a value an earlier step produced. */
export type TraceInput =
    | { Value: unknown }
    | { Pool: string; FromStep: number; Variable: string };

export interface TraceStep {
    /** Unique in its trace; references to it survive removing other steps. */
    Id: number;
    Kind: 'setup' | 'action';
    RequestId: string;
    Name: string;
    Inputs: Record<string, TraceInput>;
}

/** A sequence that broke a rule, kept so later runs check it again. */
export interface SavedFailure {
    Id: string;
    Rule: string;
    Steps: TraceStep[];
    Seed: number;
    FoundAt: string;
}

export const SUITE_LIMITS = {
    weight: { min: 0, max: 100 },
    budget: { min: 1, max: 1_000_000 },
    stepsPerSequence: { min: 1, max: 500 },
    stringLength: { min: 0, max: 10_000 },
    places: { min: 0, max: 10 },
} as const;

const PRESETS: readonly ExplorationPreset[] = ['quick', 'ci', 'deep', 'custom'];

/**
 * A set of rules that must always hold, and how to look for a sequence of
 * requests that breaks one: which requests to pick from, how to make up
 * their inputs, and how long to look.
 */
export class InvariantSuite {
    //#region private
    private static clamp(value: unknown, limits: { min: number; max: number }, fallback: number): number {
        if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
        return Math.min(limits.max, Math.max(limits.min, Math.round(value)));
    }

    private static finite(value: unknown, fallback: number): number {
        return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    }

    private static readRef(obj: any): SuiteRequestRef | null {
        if (!obj || typeof obj !== 'object' || !IdCommon.isId(obj.RequestId)) return null;
        return {
            Id: IdCommon.isId(obj.Id) ? obj.Id : IdCommon.newId(),
            RequestId: obj.RequestId,
            ...(typeof obj.Name === 'string' && obj.Name ? { Name: obj.Name } : {}),
        };
    }

    private static readRefs(value: unknown): SuiteStepRef[] {
        return Array.isArray(value) ? value.map(InvariantSuite.readRef).filter((ref): ref is SuiteStepRef => !!ref) : [];
    }

    /** A generator of a kind this build doesn't know is dropped, with its input. */
    private static readGenerator(obj: any): InputGenerator | null {
        if (!obj || typeof obj !== 'object') return null;
        switch (obj.Kind) {
            case 'integer': {
                const min = Math.round(InvariantSuite.finite(obj.Min, 0));
                return { Kind: 'integer', Min: min, Max: Math.max(min, Math.round(InvariantSuite.finite(obj.Max, 100))) };
            }
            case 'decimal': {
                const min = InvariantSuite.finite(obj.Min, 0);
                return {
                    Kind: 'decimal',
                    Min: min,
                    Max: Math.max(min, InvariantSuite.finite(obj.Max, 100)),
                    Places: InvariantSuite.clamp(obj.Places, SUITE_LIMITS.places, 2),
                };
            }
            case 'string':
                return { Kind: 'string', MaxLength: InvariantSuite.clamp(obj.MaxLength, SUITE_LIMITS.stringLength, 20) };
            case 'oneOf':
                return Array.isArray(obj.Values) && obj.Values.length ? { Kind: 'oneOf', Values: [...obj.Values] } : null;
            case 'boolean':
                return { Kind: 'boolean' };
            case 'fromPool':
                return typeof obj.Pool === 'string' && obj.Pool ? { Kind: 'fromPool', Pool: obj.Pool } : null;
            default:
                return null;
        }
    }

    private static readInputs(value: unknown): SuiteInput[] {
        if (!Array.isArray(value)) return [];
        const inputs: SuiteInput[] = [];
        for (const obj of value) {
            const generator = InvariantSuite.readGenerator(obj?.Generator);
            if (typeof obj?.Name === 'string' && obj.Name && generator && !inputs.some(input => input.Name === obj.Name)) {
                inputs.push({ Name: obj.Name, Generator: generator });
            }
        }
        return inputs;
    }

    private static readPools(value: unknown): SuitePool[] {
        if (!Array.isArray(value)) return [];
        return value
            .filter(obj => typeof obj?.Name === 'string' && obj.Name && Array.isArray(obj.Variables))
            .map(obj => ({ Name: obj.Name, Variables: obj.Variables.filter((name: unknown) => typeof name === 'string' && name) }));
    }

    private static readRules(obj: any): SuiteRule[] {
        if (typeof obj.Rules === 'string') return InvariantSuite.legacyRules(obj.Rules, InvariantSuite.readRefs(obj.Probes));
        if (!Array.isArray(obj.Rules)) return [];
        return obj.Rules
            .filter((rule: any) => rule && typeof rule === 'object' && typeof rule.Name === 'string')
            .map((rule: any) => ({
                Id: IdCommon.isId(rule.Id) ? rule.Id : IdCommon.newId(),
                Name: rule.Name,
                Reads: InvariantSuite.readRefs(rule.Reads),
                Code: typeof rule.Code === 'string' ? rule.Code : '',
            }));
    }

    /**
     * A suite saved before rules stood alone kept them in one script, its probes apart.
     * The script becomes one rule that reads every probe; it still declares its own rules.
     */
    private static legacyRules(script: string, probes: SuiteStepRef[]): SuiteRule[] {
        if (!script.trim() && !probes.length) return [];
        const names = [...script.matchAll(/orpheus\.invariant\(\s*(['"`])(.+?)\1/g)].map(match => match[2]);
        return [{ Id: IdCommon.newId(), Name: names.length === 1 ? names[0] : 'Rules', Reads: probes, Code: script }];
    }

    private static readSettings(obj: any): SuiteSettings {
        const defaults = InvariantSuite.defaultSettings();
        return {
            Preset: PRESETS.includes(obj?.Preset) ? obj.Preset : defaults.Preset,
            Budget: InvariantSuite.clamp(obj?.Budget, SUITE_LIMITS.budget, defaults.Budget),
            StepsPerSequence: InvariantSuite.clamp(obj?.StepsPerSequence, SUITE_LIMITS.stepsPerSequence, defaults.StepsPerSequence),
            ...(Number.isInteger(obj?.Seed) && obj.Seed >= 0 ? { Seed: obj.Seed >>> 0 } : {}),
            ...(obj?.InRangeOnly === true ? { InRangeOnly: true } : {}),
            ...(IdCommon.isId(obj?.EnvironmentId) ? { EnvironmentId: obj.EnvironmentId } : {}),
        };
    }

    private static readTraceInput(obj: any): TraceInput | null {
        if (!obj || typeof obj !== 'object') return null;
        if (typeof obj.Pool === 'string' && Number.isInteger(obj.FromStep) && typeof obj.Variable === 'string') {
            return { Pool: obj.Pool, FromStep: obj.FromStep, Variable: obj.Variable };
        }
        return 'Value' in obj ? { Value: obj.Value } : null;
    }

    private static readTraceStep(obj: any): TraceStep | null {
        if (!obj || typeof obj !== 'object' || !Number.isInteger(obj.Id) || !IdCommon.isId(obj.RequestId)) return null;
        const inputs: Record<string, TraceInput> = {};
        for (const [name, value] of Object.entries(obj.Inputs ?? {})) {
            const input = InvariantSuite.readTraceInput(value);
            if (input) inputs[name] = input;
        }
        return {
            Id: obj.Id,
            Kind: obj.Kind === 'setup' ? 'setup' : 'action',
            RequestId: obj.RequestId,
            Name: typeof obj.Name === 'string' ? obj.Name : '',
            Inputs: inputs,
        };
    }

    private static readFailures(value: unknown): SavedFailure[] {
        if (!Array.isArray(value)) return [];
        const failures: SavedFailure[] = [];
        for (const obj of value) {
            if (!obj || typeof obj !== 'object' || typeof obj.Rule !== 'string' || !Array.isArray(obj.Steps)) continue;
            failures.push({
                Id: IdCommon.isId(obj.Id) ? obj.Id : IdCommon.newId(),
                Rule: obj.Rule,
                Steps: obj.Steps.map(InvariantSuite.readTraceStep).filter((step: TraceStep | null): step is TraceStep => !!step),
                Seed: Number.isInteger(obj.Seed) ? obj.Seed >>> 0 : 0,
                FoundAt: typeof obj.FoundAt === 'string' ? obj.FoundAt : '',
            });
        }
        return failures;
    }
    //#endregion

    //#region constructor
    constructor(name: string, id?: string) {
        this.Id = id ?? IdCommon.newId();
        this.Name = name;
    }
    //#endregion

    //#region public
    public Id: string;
    public Name: string;
    public Description: string = '';
    public Actions: SuiteAction[] = [];
    /** Sent at the start of every sequence, such as a reset or a login. */
    public Setup: SuiteStepRef[] = [];
    public Inputs: SuiteInput[] = [];
    public Pools: SuitePool[] = [];
    public Rules: SuiteRule[] = [];
    /** Breaks when any response, probes included, has a 5xx status. */
    public NoServerErrors: boolean = true;
    public Settings: SuiteSettings = InvariantSuite.defaultSettings();
    public SavedFailures: SavedFailure[] = [];
    /** Written or changed by the assistant and not yet reviewed by the user; copies keep it. */
    public AssistantEdited: boolean = false;

    public static defaultSettings(): SuiteSettings {
        return { Preset: 'quick', Budget: 500, StepsPerSequence: 20 };
    }

    /** The requests the rules read, each once, sent in this order after every step. */
    public get Probes(): SuiteStepRef[] {
        const seen = new Set<string>();
        return this.Rules.flatMap(rule => rule.Reads).filter(ref => !seen.has(ref.RequestId) && !!seen.add(ref.RequestId));
    }

    public static newRule(name: string, code = ''): SuiteRule {
        return { Id: IdCommon.newId(), Name: name, Reads: [], Code: code };
    }

    public static newAction(requestId: string, name?: string): SuiteAction {
        return { Id: IdCommon.newId(), RequestId: requestId, Weight: 1, ...(name ? { Name: name } : {}) };
    }

    public static newStepRef(requestId: string, name?: string): SuiteStepRef {
        return { Id: IdCommon.newId(), RequestId: requestId, ...(name ? { Name: name } : {}) };
    }

    public toJSON(): any {
        return {
            Id: this.Id,
            Name: this.Name,
            ...(this.Description ? { Description: this.Description } : {}),
            Actions: this.Actions.map(action => ({ ...action })),
            Setup: this.Setup.map(ref => ({ ...ref })),
            Inputs: this.Inputs.map(input => ({ Name: input.Name, Generator: { ...input.Generator } })),
            Pools: this.Pools.map(pool => ({ Name: pool.Name, Variables: [...pool.Variables] })),
            Rules: this.Rules.map(rule => ({ ...rule, Reads: rule.Reads.map(ref => ({ ...ref })) })),
            NoServerErrors: this.NoServerErrors,
            Settings: { ...this.Settings },
            ...(this.SavedFailures.length ? { SavedFailures: JSON.parse(JSON.stringify(this.SavedFailures)) } : {}),
            ...(this.AssistantEdited ? { AssistantEdited: true } : {}),
        };
    }

    /** Null for anything that isn't a saved suite. */
    public static fromObject(obj: any): InvariantSuite | null {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

        const suite = new InvariantSuite(typeof obj.Name === 'string' ? obj.Name : '', IdCommon.isId(obj.Id) ? obj.Id : undefined);
        if (typeof obj.Description === 'string') suite.Description = obj.Description;
        suite.Actions = Array.isArray(obj.Actions)
            ? obj.Actions
                .map((action: any) => {
                    const ref = InvariantSuite.readRef(action);
                    return ref ? { ...ref, Weight: InvariantSuite.clamp(action.Weight, SUITE_LIMITS.weight, 1) } : null;
                })
                .filter((action: SuiteAction | null): action is SuiteAction => !!action)
            : [];
        suite.Setup = InvariantSuite.readRefs(obj.Setup);
        suite.Inputs = InvariantSuite.readInputs(obj.Inputs);
        suite.Pools = InvariantSuite.readPools(obj.Pools);
        suite.Rules = InvariantSuite.readRules(obj);
        suite.NoServerErrors = obj.NoServerErrors !== false;
        suite.Settings = InvariantSuite.readSettings(obj.Settings);
        suite.SavedFailures = InvariantSuite.readFailures(obj.SavedFailures);
        suite.AssistantEdited = obj.AssistantEdited === true;
        return suite;
    }

    /** A separate suite with the same content: new suite, step and failure ids. */
    public static copyOf(suite: InvariantSuite, name: string): InvariantSuite {
        const copy = InvariantSuite.fromObject(JSON.parse(JSON.stringify(suite.toJSON())))!;
        copy.Id = IdCommon.newId();
        copy.Name = name;
        copy.Actions = copy.Actions.map(action => ({ ...action, Id: IdCommon.newId() }));
        copy.Setup = copy.Setup.map(ref => ({ ...ref, Id: IdCommon.newId() }));
        copy.Rules = copy.Rules.map(rule => ({ ...rule, Id: IdCommon.newId(), Reads: rule.Reads.map(ref => ({ ...ref, Id: IdCommon.newId() })) }));
        copy.SavedFailures = copy.SavedFailures.map(failure => ({ ...failure, Id: IdCommon.newId() }));
        return copy;
    }
    //#endregion
}
