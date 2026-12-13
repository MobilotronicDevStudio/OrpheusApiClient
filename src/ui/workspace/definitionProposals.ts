import { DefinitionText } from '@shared/assistant/definitionText';
import { diffLines, diffStats } from '@shared/assistant/lineDiff';
import { StateSummaries } from '@shared/assistant/stateSummaries';
import type {
    DefinitionOutcome,
    PlanDefinition,
    PlanProposal,
    RequestRef,
    SuiteDefinition,
    SuiteProposal,
} from '@shared/assistant/stateBridgeProtocol';
import { InvariantCommon } from '@shared/invariants/invariantCommon';
import type { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection';
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon';
import { ExecutionPlan, type ExecutionPlanStep } from '@shared/models/api/executionPlan';
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon';
import { InvariantSuite } from '@shared/models/api/invariantSuite';
import { addChangeCard, type ChangeCard, type ChangeSection } from '../assistant/changes';
import { ChangeCardCommon } from './changeCardCommon';
import type { CollectionStore } from './collectionStore';

type Definition = ExecutionPlan | InvariantSuite;

export interface DefinitionView {
    /** Whether the suite's or plan's tab has edits not saved yet. */
    hasUnsavedChanges(item: Definition): boolean;
    /** Rereads an open tab after the suite or plan changed. */
    reload(item: Definition): void;
    close(item: Definition): void;
}

export interface DefinitionProposalsOptions {
    store: Pick<CollectionStore, 'save'>;
    /** The workspace, while it is mounted. */
    view: () => DefinitionView | null | undefined;
    openAssistant: () => void;
    t: (key: string, params?: Record<string, unknown>) => string;
    collections: () => ApiCollection[];
    environmentName: (id: string) => string;
}

/**
 * Suites and plans the assistant proposes, new or changed. Like its other
 * changes, each is a card with a diff, applied at once in "allow all" mode,
 * otherwise once the user accepts it, and it can be undone until edited.
 * What it writes stays flagged until the user reviews it: suite inputs and
 * plan variables can decide where requests go.
 */
export class DefinitionProposals {
    //#region private
    private readonly options: DefinitionProposalsOptions;

    private t(key: string, params?: Record<string, unknown>): string {
        return this.options.t(key, params);
    }

    /** A request's model id, from a ref the assistant gave; it must be in the collection. */
    private requestId(collection: ApiCollection, ref: RequestRef): string {
        const request = StateSummaries.findRequest(this.options.collections(), ref);
        if (!request || !CollectionTreeCommon.contains(collection, request)) throw new Error(this.t('assistant.definition.unknownRequest'));
        return request.Id;
    }

    private folderAt(collection: ApiCollection, path: string[]): ApiCollectionFolder {
        const folder = path.length ? CollectionTreeCommon.containerAt(collection, path) : null;
        if (!folder) throw new Error(this.t('assistant.definition.unknownFolder', { path: path.join(' / ') }));
        return folder as ApiCollectionFolder;
    }

    private sections(field: 'suite' | 'plan', before: string, after: string, rules?: { before: string; after: string }): ChangeSection[] {
        const sections: ChangeSection[] = [];
        const definition = diffLines(before, after);
        if (definition.some(line => line.kind !== 'same')) sections.push({ field, lines: definition, ...diffStats(definition) });
        if (rules) {
            const lines = diffLines(rules.before, rules.after);
            if (lines.some(line => line.kind !== 'same')) sections.push({ field: 'rules', lines, ...diffStats(lines) });
        }
        return sections;
    }

    private applySuite(suite: InvariantSuite, collection: ApiCollection, definition: SuiteDefinition): void {
        const name = (id: string) => CollectionTreeCommon.findRequestById(collection, id)?.request.Name;
        const ref = (target: RequestRef) => {
            const id = this.requestId(collection, target);
            return InvariantSuite.newStepRef(id, name(id));
        };
        if (definition.name !== undefined) suite.Name = definition.name.trim();
        if (definition.description !== undefined) suite.Description = definition.description;
        if (definition.setup) suite.Setup = definition.setup.map(ref);
        if (definition.actions) {
            suite.Actions = definition.actions.map(action => {
                const id = this.requestId(collection, action.ref);
                return { ...InvariantSuite.newAction(id, name(id)), Weight: action.weight };
            });
        }
        if (definition.rules) {
            suite.Rules = definition.rules.map(rule => ({ ...InvariantSuite.newRule(rule.name.trim(), rule.code), Reads: rule.reads.map(ref) }));
        }
        if (definition.noServerErrors !== undefined) suite.NoServerErrors = definition.noServerErrors;

        // Inputs, pools and settings go through the model's own reading, which clamps them.
        const { Seed, EnvironmentId, ...settings } = definition.settings ?? {};
        const merged: Record<string, unknown> = { ...suite.Settings, ...settings };
        if (Seed !== undefined) merged.Seed = Seed ?? undefined;
        if (EnvironmentId !== undefined) merged.EnvironmentId = EnvironmentId ?? undefined;
        const read = InvariantSuite.fromObject({
            Name: suite.Name,
            Inputs: definition.inputs ?? suite.Inputs,
            Pools: definition.pools ?? suite.Pools,
            Settings: JSON.parse(JSON.stringify(merged)),
        })!;
        if (definition.inputs && read.Inputs.length !== definition.inputs.length) throw new Error(this.t('assistant.definition.badInputs'));
        suite.Inputs = read.Inputs;
        suite.Pools = read.Pools;
        suite.Settings = read.Settings;
    }

    private applyPlan(plan: ExecutionPlan, collection: ApiCollection, definition: PlanDefinition): void {
        if (definition.name !== undefined) plan.Name = definition.name.trim();
        if (definition.description !== undefined) plan.Description = definition.description;
        if (definition.steps) {
            plan.Steps = definition.steps.map(step => {
                let made: ExecutionPlanStep;
                if ('ref' in step) {
                    const id = this.requestId(collection, step.ref);
                    made = ExecutionPlan.newStep('request', id, CollectionTreeCommon.findRequestById(collection, id)?.request.Name);
                } else {
                    const folder = this.folderAt(collection, step.folderPath);
                    made = ExecutionPlan.newStep('folder', folder.Id, folder.Name);
                }
                return { ...made, Enabled: step.enabled ?? true, Repeat: step.repeat ?? 1 };
            });
        }
        if (definition.environmentId !== undefined) plan.EnvironmentId = definition.environmentId ?? undefined;
        for (const name of definition.variables?.remove ?? []) plan.Variables.remove(name);
        for (const [name, value] of Object.entries(definition.variables?.set ?? {})) plan.Variables.set(name, value);
        if (definition.dataRows) {
            plan.DataRows = definition.dataRows.map(row => ({ ...row }));
            plan.DataFileName = undefined;
        }
        // Settings and steps go through the model's own reading, which clamps them.
        const read = ExecutionPlan.fromObject({ ...plan.toJSON(), Settings: { ...plan.Settings, ...definition.settings } })!;
        plan.Steps = read.Steps;
        plan.Settings = read.Settings;
    }

    /**
     * Shows the card and, once accepted, applies the preview: a new item is
     * added, a changed one takes the preview's content. Undo works until the
     * item is edited again.
     */
    private async propose<T extends Definition>(args: {
        card: Omit<ChangeCard, 'id' | 'status'>;
        autoApply: boolean;
        collection: ApiCollection;
        list: T[];
        existing: T | null;
        preview: T;
        copyInto: (target: T, source: T) => void;
    }): Promise<boolean> {
        const { collection, list, existing, preview, copyInto } = args;
        const card = addChangeCard({ ...args.card, status: 'pending' });
        if (!await ChangeCardCommon.accepted(card, args.autoApply, this.options.openAssistant)) return false;
        const view = this.options.view();
        if (existing && view?.hasUnsavedChanges(existing)) {
            card.status = 'discarded';
            throw new Error(this.t('assistant.definition.unsavedTab', { name: existing.Name }));
        }

        preview.AssistantEdited = true;
        let applied: T;
        let previous: string | null = null;
        if (existing) {
            previous = JSON.stringify(existing.toJSON());
            copyInto(existing, preview);
            applied = existing;
        } else {
            list.push(preview);
            // The live (reactive) object the collection holds, so later edits reach the UI.
            applied = list[list.length - 1];
        }
        await this.options.store.save(collection);
        view?.reload(applied);

        const appliedJson = JSON.stringify(applied.toJSON());
        ChangeCardCommon.applied(card, async () => {
            const current = this.options.view();
            if (current?.hasUnsavedChanges(applied)) return this.t('assistant.definition.undoUnsaved', { name: applied.Name });
            if (JSON.stringify(applied.toJSON()) !== appliedJson) return this.t('assistant.definition.undoChanged', { name: applied.Name });
            if (previous === null) {
                const index = list.indexOf(applied);
                if (index >= 0) list.splice(index, 1);
                current?.close(applied);
            } else {
                const before = (applied instanceof InvariantSuite ? InvariantSuite.fromObject(JSON.parse(previous)) : ExecutionPlan.fromObject(JSON.parse(previous))) as T;
                copyInto(applied, before);
                // Stays flagged: it may already have run.
                applied.AssistantEdited = true;
                current?.reload(applied);
            }
            await this.options.store.save(collection);
            return ChangeCardCommon.undone(card);
        });
        return true;
    }
    //#endregion

    //#region constructor
    constructor(options: DefinitionProposalsOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public async proposeSuite(proposal: SuiteProposal, collection: ApiCollection): Promise<DefinitionOutcome> {
        const existing = proposal.suiteId ? collection.InvariantSuites.find(suite => suite.Id === proposal.suiteId) ?? null : null;
        if (proposal.suiteId && !existing) throw new Error(this.t('assistant.definition.unknownSuite'));
        if (existing && this.options.view()?.hasUnsavedChanges(existing)) throw new Error(this.t('assistant.definition.unsavedTab', { name: existing.Name }));

        const preview = existing ? InvariantSuite.fromObject(existing.toJSON())! : new InvariantSuite(proposal.definition.name?.trim() ?? '');
        this.applySuite(preview, collection, proposal.definition);
        if (!preview.Name) throw new Error(this.t('assistant.definition.noName'));
        if (InvariantCommon.isNameTaken(collection, preview.Name, existing?.Id)) throw new Error(this.t('assistant.definition.nameTaken', { name: preview.Name }));

        const describe = (suite: InvariantSuite | null) => suite ? DefinitionText.suite(suite, collection, this.options.environmentName) : '';
        const sections = this.sections('suite', describe(existing), describe(preview), { before: existing ? DefinitionText.rules(existing, collection) : '', after: DefinitionText.rules(preview, collection) });
        if (!sections.length) return { applied: true, id: preview.Id, problems: InvariantCommon.problems(collection, preview) };

        const applied = await this.propose({
            card: { kind: existing ? 'change-suite' : 'create-suite', client: proposal.client, requestName: preview.Name, collectionName: collection.Name, sections },
            autoApply: proposal.autoApply,
            collection,
            list: collection.InvariantSuites,
            existing,
            preview,
            copyInto: (target, source) => {
                const failures = target.SavedFailures;
                Object.assign(target, InvariantSuite.fromObject({ ...source.toJSON(), Id: target.Id })!, { SavedFailures: failures });
            },
        });
        if (!applied) return { applied: false, reason: this.t('assistant.change.discardedByUser') };
        return { applied: true, id: preview.Id, problems: InvariantCommon.problems(collection, preview) };
    }

    public async proposePlan(proposal: PlanProposal, collection: ApiCollection): Promise<DefinitionOutcome> {
        const existing = proposal.planId ? collection.ExecutionPlans.find(plan => plan.Id === proposal.planId) ?? null : null;
        if (proposal.planId && !existing) throw new Error(this.t('assistant.definition.unknownPlan'));
        if (existing && this.options.view()?.hasUnsavedChanges(existing)) throw new Error(this.t('assistant.definition.unsavedTab', { name: existing.Name }));

        const preview = existing ? ExecutionPlan.fromObject(existing.toJSON())! : new ExecutionPlan(proposal.definition.name?.trim() ?? '');
        this.applyPlan(preview, collection, proposal.definition);
        if (!preview.Name) throw new Error(this.t('assistant.definition.noName'));
        if (ExecutionPlanCommon.isNameTaken(collection, preview.Name, existing?.Id)) throw new Error(this.t('assistant.definition.nameTaken', { name: preview.Name }));

        const describe = (plan: ExecutionPlan | null) => plan ? DefinitionText.plan(plan, collection, this.options.environmentName) : '';
        const sections = this.sections('plan', describe(existing), describe(preview));
        if (!sections.length) return { applied: true, id: preview.Id };

        const applied = await this.propose({
            card: { kind: existing ? 'change-plan' : 'create-plan', client: proposal.client, requestName: preview.Name, collectionName: collection.Name, sections },
            autoApply: proposal.autoApply,
            collection,
            list: collection.ExecutionPlans,
            existing,
            preview,
            copyInto: (target, source) => { Object.assign(target, ExecutionPlan.fromObject({ ...source.toJSON(), Id: target.Id })!); },
        });
        if (!applied) return { applied: false, reason: this.t('assistant.change.discardedByUser') };
        return { applied: true, id: preview.Id };
    }

    /** Whether any suite or plan holds the assistant's work the user hasn't reviewed. */
    public static hasUnreviewed(collections: ApiCollection[]): boolean {
        return collections.some(collection =>
            collection.InvariantSuites.some(suite => suite.AssistantEdited)
            || collection.ExecutionPlans.some(plan => plan.AssistantEdited));
    }
    //#endregion
}
