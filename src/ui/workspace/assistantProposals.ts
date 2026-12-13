import { applyPatch, describeRequestText } from '@shared/assistant/requestPatch';
import { diffLines, diffStats } from '@shared/assistant/lineDiff';
import { requestUid } from '@shared/assistant/requestIdentity';
import type {
    ActionOutcome,
    ChangeOutcome,
    ChangeProposal,
    CreateOutcome,
    CreateProposal,
    DeleteProposal,
    MoveProposal,
    VariablesProposal,
} from '@shared/assistant/stateBridgeProtocol';
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection';
import type { ApiEnvironment } from '@shared/models/api/apiEnvironment';
import { ApiRequest } from '@shared/models/api/apiRequest';
import { CollectionTreeCommon, type TreeContainer, type TreeLocation } from '@shared/models/api/collectionTreeCommon';
import { addChangeCard, type ChangeCard, type ChangeSection } from '../assistant/changes';
import { ChangeCardCommon } from './changeCardCommon';
import type { CollectionStore } from './collectionStore';
import type { WorkspaceSession } from './workspaceSession';

export interface ProposalView {
    hasUnsavedChanges(request: ApiRequest): boolean;
    reloadRequest(request: ApiRequest): void;
    closeRequest(request: ApiRequest): void;
}

export interface AssistantProposalsOptions {
    store: CollectionStore;
    session: WorkspaceSession;
    /** The request workspace, while it is mounted. */
    view: () => ProposalView | null | undefined;
    /** Shows the chat panel, where the user decides. */
    openAssistant: () => void;
    t: (key: string, params?: Record<string, unknown>) => string;
    environments: () => ApiEnvironment[];
    persistEnvironment: (environment: ApiEnvironment) => Promise<unknown> | undefined;
    /** An open collection by id; throws when it is not open. */
    collectionById: (id: string) => ApiCollection;
    /** The folder at a path; throws for an unknown folder. */
    containerAt: (collection: ApiCollection, path: string[]) => TreeContainer;
}

interface VariableTarget {
    label: string;
    variables: { has(name: string): boolean; get(name: string): any; set(name: string, value: any): void; remove(name: string): boolean };
    edited: string[];
    save: () => Promise<void>;
}

const SCRIPT_FIELDS = [
    { field: 'preRequestScript', key: 'preRequestScript' },
    { field: 'testScript', key: 'postRequestScript' },
] as const;

/**
 * Changes the assistant proposes: to a request, a new request or folder, a
 * move, a delete, or variables. Each is shown as a card in the chat and
 * applied at once in "allow all" mode, otherwise when the user accepts it,
 * and can be undone afterwards. A delete always asks.
 */
export class AssistantProposals {
    //#region private
    private readonly options: AssistantProposalsOptions;

    private t(key: string, params?: Record<string, unknown>): string {
        return this.options.t(key, params);
    }

    private hasUnsavedChanges(request: ApiRequest): boolean {
        return this.options.view()?.hasUnsavedChanges(request) ?? false;
    }

    private decide(card: ChangeCard): Promise<boolean> {
        return ChangeCardCommon.decide(card, this.options.openAssistant);
    }

    private accepted(card: ChangeCard, autoApply: boolean): Promise<boolean> {
        return ChangeCardCommon.accepted(card, autoApply, this.options.openAssistant);
    }

    private applied(card: ChangeCard, undo: () => Promise<string | null>): void {
        ChangeCardCommon.applied(card, undo);
    }

    private undone(card: ChangeCard): null {
        return ChangeCardCommon.undone(card);
    }

    /** A card's diff sections between two states of a request: its definition, then each script. */
    private sections(before: ApiRequest | null, after: ApiRequest, scriptVersion: string): ChangeSection[] {
        const sections: ChangeSection[] = [];
        const definition = diffLines(before ? describeRequestText(before) : '', describeRequestText(after));
        if (definition.some(line => line.kind !== 'same')) sections.push({ field: 'request', lines: definition, ...diffStats(definition) });
        const scriptsBefore = before?.Script?.get(scriptVersion);
        const scriptsAfter = after.Script?.get(scriptVersion);
        for (const { field, key } of SCRIPT_FIELDS) {
            const lines = diffLines(scriptsBefore?.[key] ?? '', scriptsAfter?.[key] ?? '');
            if (lines.some(line => line.kind !== 'same')) sections.push({ field, lines, ...diffStats(lines) });
        }
        return sections;
    }

    /** Copies a request's saved state back onto it, keeping the object the tree and tabs hold. */
    private restoreRequest(request: ApiRequest, saved: string): void {
        Object.assign(request, ApiRequest.fromJSON(saved));
        // Stays flagged: the request may already have run and changed variables,
        // so the guard keeps watching until the user marks it reviewed.
        request.AssistantEdited = true;
    }

    private locate(request: ApiRequest): (TreeLocation & { collection: ApiCollection }) | null {
        for (const collection of this.options.store.collections.value) {
            const found = CollectionTreeCommon.locate(collection, request);
            if (found) return { collection, ...found };
        }
        return null;
    }

    private async createFolder(proposal: CreateProposal & { kind: 'folder' }, collection: ApiCollection, container: TreeContainer): Promise<CreateOutcome> {
        if (container.Folders.some(f => f.Name === proposal.name)) {
            throw new Error(this.t('assistant.change.folderExists', { name: proposal.name }));
        }
        const card = addChangeCard({
            kind: 'create-folder', client: proposal.client, requestName: proposal.name,
            collectionName: [collection.Name, ...proposal.folderPath].join(' / '), sections: [], status: 'pending',
        });
        if (!await this.accepted(card, proposal.autoApply)) return { applied: false, reason: this.t('assistant.change.discardedByUser') };

        container.Folders.push(new ApiCollectionFolder(proposal.name));
        await this.options.store.save(collection);
        this.applied(card, async () => {
            const added = container.Folders.find(f => f.Name === proposal.name);
            if (!added || added.Requests.length || added.Folders.length) return this.t('assistant.change.undoFolderUsed', { name: proposal.name });
            container.Folders.splice(container.Folders.indexOf(added), 1);
            await this.options.store.save(collection);
            return this.undone(card);
        });
        return { applied: true };
    }

    private async createRequest(proposal: CreateProposal & { kind: 'request' }, collection: ApiCollection, container: TreeContainer): Promise<CreateOutcome> {
        const request = new ApiRequest();
        applyPatch(request, proposal.request);
        // Flagged for review like changed requests, so the egress guard watches where it sends.
        request.AssistantEdited = true;
        const card = addChangeCard({
            kind: 'create-request', client: proposal.client, requestName: request.Name,
            collectionName: [collection.Name, ...proposal.folderPath].join(' / '),
            sections: this.sections(null, request, request.SelectedScriptVersion), status: 'pending',
        });
        if (!await this.accepted(card, proposal.autoApply)) return { applied: false, reason: this.t('assistant.change.discardedByUser') };

        container.Requests.push(request);
        // The live (reactive) object the tree holds, so later edits reach the UI.
        const added = container.Requests[container.Requests.length - 1];
        await this.options.store.save(collection);
        const appliedJson = added.toJSONString();
        this.applied(card, async () => {
            const index = container.Requests.indexOf(added);
            if (index < 0) return null;
            if (this.hasUnsavedChanges(added)) return this.t('assistant.change.undoUnsaved', { request: added.Name });
            if (added.toJSONString() !== appliedJson) return this.t('assistant.change.undoChanged', { request: added.Name });
            this.options.view()?.closeRequest(added);
            container.Requests.splice(index, 1);
            await this.options.store.save(collection);
            return this.undone(card);
        });
        return {
            applied: true,
            ref: { collectionId: collection.Id, folderPath: proposal.folderPath, index: container.Requests.indexOf(added), uid: requestUid(added) },
        };
    }

    private variableTarget(proposal: VariablesProposal): VariableTarget {
        if (proposal.scope === 'environment') {
            const environment = this.options.environments().find(e => e.Id === proposal.environmentId);
            if (!environment) throw new Error(this.t('assistant.unknownEnvironment', { id: proposal.environmentId ?? '' }));
            return {
                label: environment.Name, variables: environment.Variables, edited: environment.AssistantEditedVariables,
                save: async () => { await this.options.persistEnvironment(environment); },
            };
        }
        if (proposal.scope === 'collection') {
            const collection = this.options.collectionById(proposal.collectionId ?? '');
            return {
                label: collection.Name, variables: collection.Variables, edited: collection.AssistantEditedVariables,
                save: () => this.options.store.save(collection),
            };
        }
        const globals = this.options.session.globals.value;
        return {
            label: this.t('assistant.change.globals'), variables: globals.Variables, edited: globals.AssistantEditedVariables,
            save: () => this.options.session.saveGlobals(),
        };
    }
    //#endregion

    //#region constructor
    constructor(options: AssistantProposalsOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    /**
     * Changes a request. Unsaved edits in the request's tab always win; the
     * change is refused instead.
     */
    public async proposeChange(proposal: ChangeProposal, request: ApiRequest): Promise<ChangeOutcome> {
        const requestName = request.Name;
        if (this.hasUnsavedChanges(request)) throw new Error(this.t('assistant.change.unsavedTab', { request: requestName }));

        const scriptVersion = proposal.patch.scriptVersion ?? (request.SelectedScriptVersion || 'Default');
        const preview = ApiRequest.fromJSON(request.toJSONString());
        applyPatch(preview, proposal.patch);
        const sections = this.sections(request, preview, scriptVersion);
        if (!sections.length) return { applied: true, requestName };

        const versionExists = request.Script?.has(scriptVersion) ?? false;
        const touchesScripts = proposal.patch.preRequestScript !== undefined || proposal.patch.testScript !== undefined;
        const card = addChangeCard({
            kind: 'change',
            client: proposal.client,
            requestName,
            collectionName: this.options.store.ownerOf(request)?.Name ?? '',
            // Named only when versions are in play, so single-version requests read as before.
            ...(touchesScripts && ((request.Script?.size ?? 0) > 1 || !versionExists) ? { version: scriptVersion, newVersion: !versionExists } : {}),
            sections,
            status: 'pending',
        });

        if (!proposal.autoApply) {
            if (!await this.decide(card)) return { applied: false, requestName, reason: this.t('assistant.change.discardedByUser') };
            // The tab may have been edited while the card waited.
            if (this.hasUnsavedChanges(request)) {
                card.status = 'discarded';
                throw new Error(this.t('assistant.change.unsavedTab', { request: requestName }));
            }
        }

        const previous = request.toJSONString();
        applyPatch(request, proposal.patch);
        request.AssistantEdited = true;
        await this.saveOwner(request);
        this.options.view()?.reloadRequest(request);

        const appliedJson = request.toJSONString();
        this.applied(card, async () => {
            if (this.hasUnsavedChanges(request)) return this.t('assistant.change.undoUnsaved', { request: requestName });
            if (request.toJSONString() !== appliedJson) return this.t('assistant.change.undoChanged', { request: requestName });
            this.restoreRequest(request, previous);
            await this.saveOwner(request);
            this.options.view()?.reloadRequest(request);
            return this.undone(card);
        });
        return { applied: true, requestName };
    }

    public async proposeCreation(proposal: CreateProposal, collection: ApiCollection): Promise<CreateOutcome> {
        const container = this.options.containerAt(collection, proposal.folderPath);
        return proposal.kind === 'folder'
            ? this.createFolder(proposal, collection, container)
            : this.createRequest(proposal, collection, container);
    }

    public async proposeMove(proposal: MoveProposal, request: ApiRequest): Promise<ActionOutcome> {
        const from = this.locate(request);
        if (!from) throw new Error('That request no longer exists.');
        const toCollection = proposal.toCollectionId ? this.options.collectionById(proposal.toCollectionId) : from.collection;
        const to = this.options.containerAt(toCollection, proposal.toFolderPath);
        if (to === from.container) throw new Error(this.t('assistant.change.alreadyThere', { request: request.Name }));

        const fromLabel = [from.collection.Name, ...from.path].join(' / ');
        const toLabel = [toCollection.Name, ...proposal.toFolderPath].join(' / ');
        const card = addChangeCard({
            kind: 'move', client: proposal.client, requestName: request.Name,
            collectionName: '', detail: this.t('assistant.change.moveDetail', { from: fromLabel, to: toLabel }),
            sections: [], status: 'pending',
        });
        if (!await this.accepted(card, proposal.autoApply)) return { applied: false, reason: this.t('assistant.change.discardedByUser') };

        const saveBoth = async () => {
            await this.options.store.save(from.collection);
            if (toCollection !== from.collection) await this.options.store.save(toCollection);
        };
        from.container.Requests.splice(from.index, 1);
        to.Requests.push(request);
        // Its inherited auth can change with its folder, so the guard watches it.
        request.AssistantEdited = true;
        await saveBoth();

        this.applied(card, async () => {
            const at = to.Requests.indexOf(request);
            if (at < 0) return this.t('assistant.change.undoChanged', { request: request.Name });
            to.Requests.splice(at, 1);
            from.container.Requests.splice(Math.min(from.index, from.container.Requests.length), 0, request);
            await saveBoth();
            return this.undone(card);
        });
        return {
            applied: true,
            ref: { collectionId: toCollection.Id, folderPath: proposal.toFolderPath, index: to.Requests.indexOf(request), uid: requestUid(request) },
        };
    }

    /** Deletes a request once the user confirms; it always asks, whatever the approval mode. */
    public async proposeDelete(proposal: DeleteProposal, request: ApiRequest): Promise<ActionOutcome> {
        const from = this.locate(request);
        if (!from) throw new Error('That request no longer exists.');
        const lines = diffLines(describeRequestText(request), '');
        const card = addChangeCard({
            kind: 'delete', client: proposal.client, requestName: request.Name,
            collectionName: [from.collection.Name, ...from.path].join(' / '),
            sections: [{ field: 'request', lines, ...diffStats(lines) }], status: 'pending',
        });
        if (!await this.decide(card)) return { applied: false, reason: this.t('assistant.change.keptByUser') };
        if (this.hasUnsavedChanges(request)) {
            card.status = 'discarded';
            throw new Error(this.t('assistant.change.unsavedTab', { request: request.Name }));
        }

        this.options.view()?.closeRequest(request);
        const index = from.container.Requests.indexOf(request);
        from.container.Requests.splice(index, 1);
        await this.options.store.save(from.collection);

        this.applied(card, async () => {
            from.container.Requests.splice(Math.min(index, from.container.Requests.length), 0, request);
            await this.options.store.save(from.collection);
            return this.undone(card);
        });
        return { applied: true };
    }

    /** Sets or removes variables. The names stay flagged until the user reviews them. */
    public async proposeVariables(proposal: VariablesProposal): Promise<ActionOutcome> {
        const target = this.variableTarget(proposal);
        const names = [...new Set([...Object.keys(proposal.change.set ?? {}), ...(proposal.change.remove ?? [])])];
        const describe = (read: (name: string) => unknown) =>
            names.flatMap(name => (read(name) === undefined ? [] : [`${name} = ${String(read(name))}`])).join('\n');
        const current = (name: string) => (target.variables.has(name) ? target.variables.get(name) : undefined);
        const next = (name: string) => (proposal.change.remove?.includes(name) ? undefined : proposal.change.set?.[name] ?? current(name));
        const lines = diffLines(describe(current), describe(next));
        if (!lines.some(line => line.kind !== 'same')) return { applied: true };

        const card = addChangeCard({
            kind: 'variables', client: proposal.client, requestName: target.label, collectionName: '',
            sections: [{ field: 'variables', lines, ...diffStats(lines) }], status: 'pending',
        });
        if (!await this.accepted(card, proposal.autoApply)) return { applied: false, reason: this.t('assistant.change.discardedByUser') };

        const previous = new Map(names.map(name => [name, current(name)]));
        for (const name of proposal.change.remove ?? []) target.variables.remove(name);
        for (const [name, value] of Object.entries(proposal.change.set ?? {})) target.variables.set(name, value);
        for (const name of names) if (!target.edited.includes(name)) target.edited.push(name);
        await target.save();

        const appliedValues = new Map(names.map(name => [name, current(name)]));
        this.applied(card, async () => {
            if (names.some(name => current(name) !== appliedValues.get(name))) return this.t('assistant.change.undoVariablesChanged');
            for (const [name, value] of previous) {
                if (value === undefined) target.variables.remove(name);
                else target.variables.set(name, value);
            }
            // Stays flagged: requests may already have used the changed values.
            await target.save();
            return this.undone(card);
        });
        return { applied: true };
    }

    public async saveOwner(request: ApiRequest): Promise<void> {
        const collection = this.options.store.ownerOf(request);
        if (collection) await this.options.store.save(collection);
    }

    public unreviewedVariables(): { label: string; names: string[] }[] {
        return [
            ...this.options.environments().map(e => ({ label: e.Name, names: e.AssistantEditedVariables })),
            ...this.options.store.collections.value.map(c => ({ label: c.Name, names: c.AssistantEditedVariables })),
            { label: this.t('assistant.change.globals'), names: this.options.session.globals.value.AssistantEditedVariables },
        ].filter(entry => entry.names.length);
    }

    /** The user reviewed the assistant's variable changes: the flags are cleared and saved. */
    public async markVariablesReviewed(): Promise<void> {
        for (const environment of this.options.environments()) {
            if (!environment.AssistantEditedVariables.length) continue;
            environment.AssistantEditedVariables = [];
            await this.options.persistEnvironment(environment);
        }
        for (const collection of this.options.store.collections.value) {
            if (!collection.AssistantEditedVariables.length) continue;
            collection.AssistantEditedVariables = [];
            await this.options.store.save(collection);
        }
        const globals = this.options.session.globals.value;
        if (globals.AssistantEditedVariables.length) {
            globals.AssistantEditedVariables = [];
            await this.options.session.saveGlobals();
        }
    }
    //#endregion
}
