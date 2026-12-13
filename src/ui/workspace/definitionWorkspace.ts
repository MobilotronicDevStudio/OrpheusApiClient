import { reactive } from 'vue';
import type { ApiCollection } from '@shared/models/api/apiCollection';
import { ErrorCommon } from '@shared/common/errorCommon';

/** The create-or-rename dialog of a plan or suite. */
export interface DefinitionNaming<T> {
    show: boolean;
    mode: 'create' | 'rename';
    initialName: string;
    collection: ApiCollection | null;
    item: T | null;
}

/** What can be done to a collection's plans, or to its suites. */
export interface DefinitionActions<T, Problem> {
    nameProblem(collection: ApiCollection, name: string, except?: T): Problem | null;
    create(collection: ApiCollection, name: string): Promise<T>;
    rename(collection: ApiCollection, item: T, name: string): Promise<void>;
    duplicate(collection: ApiCollection, item: T): Promise<T>;
    remove(collection: ApiCollection, item: T): Promise<void>;
}

/** The tab a plan or suite is edited in. */
export interface DefinitionTab {
    collection: ApiCollection;
    draft: { save(): void };
}

/** The messages the user sees. */
export interface WorkspaceMessages {
    success(text: string): void;
    warning(text: string): void;
    error(text: string): void;
}

export interface DefinitionWorkspaceOptions<T, Tab> {
    /** The collection the sidebar shows. */
    collection: () => ApiCollection | null;
    /** Opens the item's tab, or shows it if it is open. */
    openTab: (collection: ApiCollection, item: T) => Tab | undefined;
    /** Records the open tabs, after any change to them. */
    persistSession: () => void;
    save: (collection: ApiCollection) => Promise<void>;
    messages: WorkspaceMessages;
    t: (key: string, params?: Record<string, unknown>) => string;
}

/**
 * A collection's execution plans or invariant suites as the workspace shows
 * them: listed in the sidebar, named in a dialog, edited and run in a tab.
 */
export abstract class DefinitionWorkspace<T extends { Name: string }, Tab extends DefinitionTab, Problem> {
    //#region protected
    protected readonly options: DefinitionWorkspaceOptions<T, Tab>;

    protected abstract readonly actions: DefinitionActions<T, Problem>;

    /** A name not yet taken in the collection, for a new item. */
    protected abstract defaultName(collection: ApiCollection): string;
    //#endregion

    //#region constructor
    constructor(options: DefinitionWorkspaceOptions<T, Tab>) {
        this.options = options;
    }
    //#endregion

    //#region public
    /** Runs the tab's item as edited, saved or not. */
    public abstract run(tab: Tab): Promise<void>;

    public readonly naming: DefinitionNaming<T> = reactive({
        show: false,
        mode: 'create',
        initialName: '',
        collection: null,
        item: null,
    }) as DefinitionNaming<T>;

    public openNaming(mode: 'create' | 'rename', item?: T): void {
        const collection = this.options.collection();
        if (!collection) return;
        Object.assign(this.naming, {
            show: true,
            mode,
            collection,
            item: item ?? null,
            initialName: item?.Name ?? this.defaultName(collection),
        });
    }

    public nameProblem(name: string): Problem | null {
        const { collection, item } = this.naming;
        return collection ? this.actions.nameProblem(collection, name, item ?? undefined) : null;
    }

    public async named(name: string): Promise<void> {
        const { collection, item, mode } = this.naming;
        if (!collection) return;
        try {
            if (mode === 'rename' && item) await this.actions.rename(collection, item, name);
            else await this.actions.create(collection, name);
            this.options.persistSession();
        } catch (error) {
            this.options.messages.error(ErrorCommon.messageOf(error));
        }
    }

    public open(item: T): Tab | undefined {
        const collection = this.options.collection();
        if (!collection) return undefined;
        const tab = this.options.openTab(collection, item);
        this.options.persistSession();
        return tab;
    }

    /** Runs from the sidebar: through the item's tab, so what it shows has somewhere to go. */
    public runFromList(item: T): void {
        const tab = this.open(item);
        if (tab) void this.run(tab);
    }

    public async duplicate(item: T): Promise<void> {
        const collection = this.options.collection();
        if (!collection) return;
        await this.actions.duplicate(collection, item);
        this.options.persistSession();
    }

    /** Keeps the tab's edits and writes them to the collection. */
    public save(tab: Tab): void {
        tab.draft.save();
        void this.options.save(tab.collection);
    }

    public async remove(item: T): Promise<void> {
        const collection = this.options.collection();
        if (!collection) return;
        await this.actions.remove(collection, item);
        this.options.persistSession();
    }
    //#endregion
}
