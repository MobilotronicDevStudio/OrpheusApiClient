import { Dictionary } from "../../common/dictionary";
import { IdCommon } from "../../common/idCommon";
import type { CollectionRunMode } from "../../types/collectionRunTypes";
import type { DataRow } from "../../importExport/dataFile";

export type PlanStepKind = 'request' | 'folder';

interface PlanStepBase {
    Id: string;
    Enabled: boolean;
    Repeat: number;
    /** The target's name when the step was last saved, shown once the target is gone. */
    Name?: string;
}

export type ExecutionPlanStep =
    | (PlanStepBase & { Kind: 'request'; RequestId: string })
    | (PlanStepBase & { Kind: 'folder'; FolderId: string });

export interface ExecutionPlanSettings {
    Mode: CollectionRunMode;
    Concurrency: number;
    Iterations: number;
    StopOnFirstFailure: boolean;
    /** In serial runs the pause between requests, in parallel runs the least time between two starts. */
    DelayMs: number;
}

export const PLAN_LIMITS = {
    concurrency: { min: 1, max: 20 },
    iterations: { min: 1, max: 1000 },
    repeat: { min: 1, max: 1000 },
    delayMs: { min: 0, max: 600_000 },
} as const;

/**
 * A named way of running a collection: which requests and folders, in what
 * order, how often, and with which settings, environment, data and variables.
 */
export class ExecutionPlan {
    //#region private
    private static clamp(value: unknown, limits: { min: number; max: number }, fallback: number): number {
        if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
        return Math.min(limits.max, Math.max(limits.min, Math.round(value)));
    }

    private static readSettings(obj: any): ExecutionPlanSettings {
        const defaults = ExecutionPlan.defaultSettings();
        return {
            Mode: obj?.Mode === 'parallel' ? 'parallel' : 'serial',
            Concurrency: ExecutionPlan.clamp(obj?.Concurrency, PLAN_LIMITS.concurrency, defaults.Concurrency),
            Iterations: ExecutionPlan.clamp(obj?.Iterations, PLAN_LIMITS.iterations, defaults.Iterations),
            StopOnFirstFailure: obj?.StopOnFirstFailure === true,
            DelayMs: ExecutionPlan.clamp(obj?.DelayMs, PLAN_LIMITS.delayMs, defaults.DelayMs),
        };
    }

    /** A step whose kind or target this build doesn't know is dropped. */
    private static readStep(obj: any): ExecutionPlanStep | null {
        if (!obj || typeof obj !== 'object') return null;
        const base: PlanStepBase = {
            Id: IdCommon.isId(obj.Id) ? obj.Id : IdCommon.newId(),
            Enabled: obj.Enabled !== false,
            Repeat: ExecutionPlan.clamp(obj.Repeat, PLAN_LIMITS.repeat, 1),
            ...(typeof obj.Name === 'string' && obj.Name ? { Name: obj.Name } : {}),
        };
        if (obj.Kind === 'request' && IdCommon.isId(obj.RequestId)) return { ...base, Kind: 'request', RequestId: obj.RequestId };
        if (obj.Kind === 'folder' && IdCommon.isId(obj.FolderId)) return { ...base, Kind: 'folder', FolderId: obj.FolderId };
        return null;
    }

    private static readDataRows(value: unknown): DataRow[] {
        if (!Array.isArray(value)) return [];
        return value.filter((row): row is DataRow => !!row && typeof row === 'object' && !Array.isArray(row));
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
    public Steps: ExecutionPlanStep[] = [];
    public Settings: ExecutionPlanSettings = ExecutionPlan.defaultSettings();
    /** The environment the plan runs with; absent means the collection's selected one. */
    public EnvironmentId?: string;
    /** Variables that win over the environment and lose to the request's own. */
    public Variables: Dictionary<string, any> = new Dictionary<string, any>();
    /** One iteration per row; when present, decides the iteration count. */
    public DataRows: DataRow[] = [];
    /** The file the rows were imported from, for display only. */
    public DataFileName?: string;
    /** Written or changed by the assistant and not yet reviewed by the user; copies keep it. */
    public AssistantEdited: boolean = false;

    public static defaultSettings(): ExecutionPlanSettings {
        return { Mode: 'serial', Concurrency: 5, Iterations: 1, StopOnFirstFailure: false, DelayMs: 0 };
    }

    public static newStep(kind: PlanStepKind, targetId: string, name?: string): ExecutionPlanStep {
        const base: PlanStepBase = { Id: IdCommon.newId(), Enabled: true, Repeat: 1, ...(name ? { Name: name } : {}) };
        return kind === 'request' ? { ...base, Kind: 'request', RequestId: targetId } : { ...base, Kind: 'folder', FolderId: targetId };
    }

    public static targetOf(step: ExecutionPlanStep): string {
        return step.Kind === 'request' ? step.RequestId : step.FolderId;
    }

    public toJSON(): any {
        return {
            Id: this.Id,
            Name: this.Name,
            ...(this.Description ? { Description: this.Description } : {}),
            Steps: this.Steps.map(step => ({ ...step })),
            Settings: { ...this.Settings },
            ...(this.EnvironmentId ? { EnvironmentId: this.EnvironmentId } : {}),
            ...(this.Variables.size ? { Variables: { ...this.Variables.items } } : {}),
            ...(this.DataRows.length ? { DataRows: this.DataRows.map(row => ({ ...row })) } : {}),
            ...(this.DataFileName ? { DataFileName: this.DataFileName } : {}),
            ...(this.AssistantEdited ? { AssistantEdited: true } : {}),
        };
    }

    /** Null for anything that isn't a saved plan. */
    public static fromObject(obj: any): ExecutionPlan | null {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

        const plan = new ExecutionPlan(typeof obj.Name === 'string' ? obj.Name : '', IdCommon.isId(obj.Id) ? obj.Id : undefined);
        if (typeof obj.Description === 'string') plan.Description = obj.Description;
        plan.Steps = Array.isArray(obj.Steps)
            ? obj.Steps.map((step: unknown) => ExecutionPlan.readStep(step)).filter((step: ExecutionPlanStep | null): step is ExecutionPlanStep => !!step)
            : [];
        plan.Settings = ExecutionPlan.readSettings(obj.Settings);
        if (IdCommon.isId(obj.EnvironmentId)) plan.EnvironmentId = obj.EnvironmentId;
        if (obj.Variables && typeof obj.Variables === 'object') {
            Object.entries(obj.Variables).forEach(([key, value]) => plan.Variables.set(key, value));
        }
        plan.DataRows = ExecutionPlan.readDataRows(obj.DataRows);
        if (typeof obj.DataFileName === 'string' && obj.DataFileName) plan.DataFileName = obj.DataFileName;
        plan.AssistantEdited = obj.AssistantEdited === true;
        return plan;
    }

    /** A separate plan with the same content: new plan and step ids. */
    public static copyOf(plan: ExecutionPlan, name: string): ExecutionPlan {
        const copy = ExecutionPlan.fromObject(JSON.parse(JSON.stringify(plan.toJSON())))!;
        copy.Id = IdCommon.newId();
        copy.Name = name;
        copy.Steps = copy.Steps.map(step => ({ ...step, Id: IdCommon.newId() }));
        return copy;
    }
    //#endregion
}
