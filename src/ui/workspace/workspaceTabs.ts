import { markRaw, reactive } from 'vue';
import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import type { ExecutionPlan } from '@shared/models/api/executionPlan';
import type { InvariantSuite } from '@shared/models/api/invariantSuite';
import type { ApiResponse } from '@shared/api/apiRequestRunner';
import type { RequestForm, RequestFormMapper } from './requestForm';
import type { TabClosePlan } from './tabClose';
import { PlanDraft } from './planDraft';
import { RunResults } from './runResults';
import { SuiteDraft } from './suiteDraft';
import { ExplorationResults } from './explorationResults';

export interface RequestTab {
    kind: 'request';
    key: string;
    request: ApiRequest;
    form: RequestForm;
    response: ApiResponse | null;
    isLoading: boolean;
    /** The form as of the last open or save, to tell whether it has unsaved edits. */
    savedSnapshot: string;
}

export interface PlanTab {
    kind: 'plan';
    key: string;
    collection: ApiCollection;
    plan: ExecutionPlan;
    draft: PlanDraft;
    /** The plan's latest run from this tab. */
    results: RunResults;
}

export interface SuiteTab {
    kind: 'suite';
    key: string;
    collection: ApiCollection;
    suite: InvariantSuite;
    draft: SuiteDraft;
    /** The suite's latest exploration from this tab. */
    results: ExplorationResults;
}

export type WorkspaceTab = RequestTab | PlanTab | SuiteTab;

export interface WorkspaceTabsOptions {
    mapper: RequestFormMapper;
    /**
     * Called once a tab the user closed is gone, so whatever lists the open
     * tabs (the saved session) no longer includes it.
     */
    onClosed: (tab: WorkspaceTab) => void;
}

/**
 * The requests, execution plans and invariant suites open in the workspace, in tab order, and
 * which one is active. Asking before unsaved edits are thrown away is left
 * to the caller.
 */
export class WorkspaceTabs {
    //#region private
    private readonly mapper: RequestFormMapper;
    private readonly onClosed: (tab: WorkspaceTab) => void;
    // Plan and suite tabs hold markRaw class instances, which reactive's unwrapped type would misdescribe.
    private readonly state = reactive({ tabs: [] as WorkspaceTab[], activeKey: '' }) as { tabs: WorkspaceTab[]; activeKey: string };

    private remove(tab: WorkspaceTab): boolean {
        const index = this.state.tabs.findIndex(open => open.key === tab.key);
        if (index === -1) return false;
        const wasActive = tab.key === this.state.activeKey;
        this.state.tabs.splice(index, 1);

        if (wasActive && this.state.tabs.length > 0) {
            this.state.activeKey = this.state.tabs[Math.min(index, this.state.tabs.length - 1)].key;
        } else if (this.state.tabs.length === 0) {
            this.state.activeKey = '';
        }
        return true;
    }

    private static snapshot(form: RequestForm): string {
        return JSON.stringify(form);
    }

    private static newKey(): string {
        return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }
    //#endregion

    //#region constructor
    constructor(options: WorkspaceTabsOptions) {
        this.mapper = options.mapper;
        this.onClosed = options.onClosed;
    }
    //#endregion

    //#region public
    public get all(): WorkspaceTab[] { return this.state.tabs; }

    public get activeKey(): string { return this.state.activeKey; }
    public set activeKey(key: string) { this.state.activeKey = key; }

    public get active(): WorkspaceTab | null {
        return this.state.tabs.find(tab => tab.key === this.state.activeKey) ?? null;
    }

    public find(request: ApiRequest): RequestTab | null {
        return this.state.tabs.find((tab): tab is RequestTab => tab.kind === 'request' && tab.request === request) ?? null;
    }

    public findPlan(plan: ExecutionPlan): PlanTab | null {
        return this.state.tabs.find((tab): tab is PlanTab => tab.kind === 'plan' && tab.plan === plan) ?? null;
    }

    public findSuite(suite: InvariantSuite): SuiteTab | null {
        return this.state.tabs.find((tab): tab is SuiteTab => tab.kind === 'suite' && tab.suite === suite) ?? null;
    }

    public byKey(key: string): WorkspaceTab | null {
        return this.state.tabs.find(tab => tab.key === key) ?? null;
    }

    public isDirty(tab: WorkspaceTab): boolean {
        return tab.kind === 'request' ? WorkspaceTabs.snapshot(tab.form) !== tab.savedSnapshot : tab.draft.isDirty;
    }

    public get unsavedCount(): number {
        return this.state.tabs.filter(tab => this.isDirty(tab)).length;
    }

    public requests(): ApiRequest[] {
        return this.state.tabs.flatMap(tab => tab.kind === 'request' ? [tab.request] : []);
    }

    public open(request: ApiRequest): void {
        const existing = this.find(request);
        if (existing) {
            this.state.activeKey = existing.key;
            return;
        }
        const key = WorkspaceTabs.newKey();
        const form = this.mapper.toForm(request);
        this.state.tabs.push({ kind: 'request', key, request, form, response: null, isLoading: false, savedSnapshot: WorkspaceTabs.snapshot(form) });
        this.state.activeKey = key;
    }

    public openPlan(collection: ApiCollection, plan: ExecutionPlan): PlanTab {
        const existing = this.findPlan(plan);
        if (existing) {
            this.state.activeKey = existing.key;
            return existing;
        }
        const key = WorkspaceTabs.newKey();
        // The draft and results keep their own reactive state; wrapping them again would proxy their private fields.
        this.state.tabs.push({
            kind: 'plan', key, collection, plan,
            draft: markRaw(new PlanDraft({ collection, plan })),
            results: markRaw(new RunResults()),
        });
        this.state.activeKey = key;
        return this.state.tabs[this.state.tabs.length - 1] as PlanTab;
    }

    public openSuite(collection: ApiCollection, suite: InvariantSuite): SuiteTab {
        const existing = this.findSuite(suite);
        if (existing) {
            this.state.activeKey = existing.key;
            return existing;
        }
        const key = WorkspaceTabs.newKey();
        this.state.tabs.push({
            kind: 'suite', key, collection, suite,
            draft: markRaw(new SuiteDraft({ collection, suite })),
            results: markRaw(new ExplorationResults()),
        });
        this.state.activeKey = key;
        return this.state.tabs[this.state.tabs.length - 1] as SuiteTab;
    }

    /** Closes a tab the user closed, activating its nearest neighbour when it was the active one. */
    public close(tab: WorkspaceTab): void {
        if (this.remove(tab)) this.onClosed(tab);
    }

    public closeMany(plan: TabClosePlan): void {
        const closing = this.state.tabs.filter(tab => plan.close.has(tab.key));
        this.state.tabs = this.state.tabs.filter(tab => !plan.close.has(tab.key));
        if (!this.active) this.state.activeKey = plan.activeAfter;
        closing.forEach(tab => this.onClosed(tab));
    }

    /** Closes a request's tab without reporting it, for a request the caller removes itself. */
    public drop(request: ApiRequest): void {
        const tab = this.find(request);
        if (tab) this.remove(tab);
    }

    public dropPlan(plan: ExecutionPlan): void {
        const tab = this.findPlan(plan);
        if (tab) this.remove(tab);
    }

    public dropSuite(suite: InvariantSuite): void {
        const tab = this.findSuite(suite);
        if (tab) this.remove(tab);
    }

    /** Writes a tab's edits onto its request without marking them saved, as a send does. */
    public apply(tab: RequestTab): void {
        this.mapper.apply(tab.form, tab.request);
    }

    public save(tab: WorkspaceTab): void {
        if (tab.kind !== 'request') {
            tab.draft.save();
            return;
        }
        this.apply(tab);
        tab.savedSnapshot = WorkspaceTabs.snapshot(tab.form);
    }

    /** Reloads an open tab without edits from its request, after a change made elsewhere. */
    public reload(request: ApiRequest): void {
        const tab = this.find(request);
        if (!tab || this.isDirty(tab)) return;
        tab.form = this.mapper.toForm(request);
        tab.savedSnapshot = WorkspaceTabs.snapshot(tab.form);
    }

    /** Shows a response in the request's tab, which stops its loading state. */
    public setResponse(request: ApiRequest, response: ApiResponse | null): void {
        const tab = this.find(request);
        if (!tab) return;
        tab.response = response;
        tab.isLoading = false;
    }

    public setLoading(request: ApiRequest, loading: boolean): void {
        const tab = this.find(request);
        if (tab) tab.isLoading = loading;
    }
    //#endregion
}
