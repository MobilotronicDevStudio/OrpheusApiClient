import { reactive } from 'vue';
import type { ApiCollection } from '@shared/models/api/apiCollection';
import { Dictionary } from '@shared/common/dictionary';
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import { VariableFlow } from '@shared/api/variableFlow';
import { ExecutionPlan, PLAN_LIMITS, type ExecutionPlanSettings, type ExecutionPlanStep, type PlanStepKind } from '@shared/models/api/executionPlan';
import { DataRows, type DataRow } from '@shared/importExport/dataFile';
import type { KeyValueRow } from '../components/KeyValueEditor.vue';

/** A plan as its tab edits it. Edits reach the plan only on save. */
export interface PlanForm {
    name: string;
    description: string;
    steps: ExecutionPlanStep[];
    settings: ExecutionPlanSettings;
    environmentId: string | null;
    variables: KeyValueRow[];
    dataRows: DataRow[];
    dataFileName: string | null;
}

export interface PlanTarget {
    kind: PlanStepKind;
    id: string;
}

/** A step as the editor lists it: what it points at, or that it points at nothing any more. */
export interface PlanStepView {
    step: ExecutionPlanStep;
    name: string;
    /** Where the target sits, as folder names joined; empty at the root. */
    location: string;
    broken: boolean;
}

/** Variables a step uses that won't be there when it runs. */
export interface PlanFlowWarning {
    /** Set only by this step's own scripts or a later step's. */
    late: string[];
    /** Set by no step, and defined in no scope. */
    missing: string[];
}

export interface PlanDraftOptions {
    collection: ApiCollection;
    plan: ExecutionPlan;
}

/** Rows above which the editor warns that the data makes the collection file large. */
export const LARGE_DATA_ROWS = 5000;
const LARGE_DATA_BYTES = 1024 * 1024;

export class PlanDraft {
    //#region private
    private readonly collection: ApiCollection;
    private readonly plan: ExecutionPlan;
    private readonly state = reactive({ form: null as unknown as PlanForm, savedSnapshot: '' });

    private initialize(): void {
        this.state.form = PlanDraft.formOf(this.plan);
        this.state.savedSnapshot = PlanDraft.snapshot(this.state.form);
    }

    private static formOf(plan: ExecutionPlan): PlanForm {
        return {
            name: plan.Name,
            description: plan.Description,
            steps: plan.Steps.map(step => ({ ...step })),
            settings: { ...plan.Settings },
            environmentId: plan.EnvironmentId ?? null,
            variables: plan.Variables.entries().map(([key, value]) => ({ key, value: String(value ?? '') })),
            dataRows: plan.DataRows.map(row => ({ ...row })),
            dataFileName: plan.DataFileName ?? null,
        };
    }

    private static snapshot(form: PlanForm): string {
        return JSON.stringify(form);
    }

    private static clamp(value: number, limits: { min: number; max: number }): number {
        return Math.min(limits.max, Math.max(limits.min, Math.round(Number.isFinite(value) ? value : limits.min)));
    }

    /** Writes the form onto a plan, each step labelled with its target's current name for if it goes. */
    private writeTo(plan: ExecutionPlan): void {
        const form = this.state.form;
        plan.Name = form.name.trim();
        plan.Description = form.description;
        plan.Steps = form.steps.map(step => {
            const name = this.targetName(step);
            return { ...step, ...(name ? { Name: name } : {}) };
        });
        plan.Settings = { ...form.settings };
        plan.EnvironmentId = form.environmentId ?? undefined;
        plan.Variables = new Dictionary<string, any>();
        for (const row of form.variables) {
            if (row.key.trim()) plan.Variables.set(row.key.trim(), row.value);
        }
        plan.DataRows = form.dataRows.map(row => ({ ...row }));
        plan.DataFileName = form.dataFileName ?? undefined;
    }

    private requestsOf(step: ExecutionPlanStep): ApiRequest[] {
        if (step.Kind === 'request') {
            const found = CollectionTreeCommon.findRequestById(this.collection, step.RequestId);
            return found ? [found.request] : [];
        }
        const found = CollectionTreeCommon.findFolderById(this.collection, step.FolderId);
        return found ? CollectionTreeCommon.requestsUnder(found.folder) : [];
    }

    private targetName(step: ExecutionPlanStep): string | undefined {
        return step.Kind === 'request'
            ? CollectionTreeCommon.findRequestById(this.collection, step.RequestId)?.request.Name
            : CollectionTreeCommon.findFolderById(this.collection, step.FolderId)?.folder.Name;
    }
    //#endregion

    //#region constructor
    constructor(options: PlanDraftOptions) {
        this.collection = options.collection;
        this.plan = options.plan;
        this.initialize();
    }
    //#endregion

    //#region public
    public get form(): PlanForm { return this.state.form; }

    public get isDirty(): boolean {
        return PlanDraft.snapshot(this.state.form) !== this.state.savedSnapshot;
    }

    /** Whether the data rows are big enough to be worth a warning about the file size. */
    public get hasLargeData(): boolean {
        const rows = this.state.form.dataRows;
        return rows.length > LARGE_DATA_ROWS || JSON.stringify(rows).length > LARGE_DATA_BYTES;
    }

    /** The steps as the editor lists them, read against the collection as it is now. */
    public get stepViews(): PlanStepView[] {
        return this.state.form.steps.map(step => {
            if (step.Kind === 'request') {
                const found = CollectionTreeCommon.findRequestById(this.collection, step.RequestId);
                return found
                    ? { step, name: found.request.Name, location: found.folders.map(folder => folder.Name).join(' / '), broken: false }
                    : { step, name: step.Name ?? '', location: '', broken: true };
            }
            const found = CollectionTreeCommon.findFolderById(this.collection, step.FolderId);
            return found
                ? { step, name: found.folder.Name, location: found.ancestry.map(folder => folder.Name).join(' / '), broken: false }
                : { step, name: step.Name ?? '', location: '', broken: true };
        });
    }

    /**
     * For each step, the variables it uses that no earlier step sets and none
     * of the known names, plan variables or data columns define. Disabled and
     * broken steps get none and set none.
     */
    public flowWarnings(known: Iterable<string>): PlanFlowWarning[] {
        const form = this.state.form;
        const defined = new Set([
            ...known,
            ...form.variables.map(row => row.key.trim()).filter(Boolean),
            ...form.dataRows.flatMap(row => Object.keys(row)),
        ]);
        const flows = form.steps.map(step => step.Enabled ? this.requestsOf(step).map(request => VariableFlow.of(request)) : []);
        const setLater = (from: number) => new Set(flows.slice(from).flat().flatMap(flow => flow.sets.map(write => write.name)));
        const setSoFar = new Set<string>();

        return flows.map((stepFlows, index) => {
            const late = new Set<string>();
            const missing = new Set<string>();
            const later = setLater(index);
            for (const flow of stepFlows) {
                for (const name of flow.uses) {
                    if (defined.has(name) || setSoFar.has(name)) continue;
                    (later.has(name) ? late : missing).add(name);
                }
                for (const write of flow.sets) setSoFar.add(write.name);
            }
            return { late: [...late], missing: [...missing] };
        });
    }

    public addTargets(targets: PlanTarget[]): void {
        for (const target of targets) {
            const step = ExecutionPlan.newStep(target.kind, target.id);
            const name = this.targetName(step);
            this.state.form.steps.push(name ? { ...step, Name: name } : step);
        }
    }

    public removeStep(index: number): void {
        this.state.form.steps.splice(index, 1);
    }

    /** Moves a step to another position; out-of-range positions are clamped. */
    public moveStep(from: number, to: number): void {
        const steps = this.state.form.steps;
        if (from < 0 || from >= steps.length) return;
        const target = Math.min(Math.max(to, 0), steps.length - 1);
        if (target === from) return;
        const [step] = steps.splice(from, 1);
        steps.splice(target, 0, step);
    }

    public setEnabled(index: number, enabled: boolean): void {
        const step = this.state.form.steps[index];
        if (step) step.Enabled = enabled;
    }

    public setRepeat(index: number, repeat: number): void {
        const step = this.state.form.steps[index];
        if (step) step.Repeat = PlanDraft.clamp(repeat, PLAN_LIMITS.repeat);
    }

    /**
     * Replaces the data rows with a file's.
     *
     * @throws {Error} when the file is not CSV or JSON rows.
     */
    public importData(content: string, extension: string, fileName: string): number {
        const rows = DataRows.parse(content, extension);
        this.state.form.dataRows = rows;
        this.state.form.dataFileName = rows.length ? fileName : null;
        return rows.length;
    }

    public clearData(): void {
        this.state.form.dataRows = [];
        this.state.form.dataFileName = null;
    }

    /** The plan as edited, unsaved edits included, as a run takes it. */
    public toPlan(): ExecutionPlan {
        const plan = new ExecutionPlan(this.plan.Name, this.plan.Id);
        this.writeTo(plan);
        return plan;
    }

    /** Writes the edits onto the plan; persisting the collection is left to the caller. */
    public save(): void {
        this.writeTo(this.plan);
        this.state.form = PlanDraft.formOf(this.plan);
        this.state.savedSnapshot = PlanDraft.snapshot(this.state.form);
    }

    /** Rereads a plan without edits, after a change made elsewhere. */
    public reload(): void {
        if (this.isDirty) return;
        this.initialize();
    }

    /** Takes the plan's new name as saved, keeping any other edits. */
    public adoptName(): void {
        const saved = JSON.parse(this.state.savedSnapshot) as PlanForm;
        saved.name = this.plan.Name;
        this.state.form.name = this.plan.Name;
        this.state.savedSnapshot = PlanDraft.snapshot(saved);
    }
    //#endregion
}
