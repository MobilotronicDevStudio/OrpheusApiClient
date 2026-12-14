import { reactive } from 'vue';
import { IpcChannel } from '@shared/types/ipc';
import {
    isCliProvider,
    type AssistantProviderId,
    type AssistantSettings,
    type CliTerminalAction,
    type ExternalEndpointStatus,
    type IpcResult,
    type ProviderStatus,
} from '@shared/assistant/assistantSettings';
import type { KeyedProvider, KeysOverview, SaveKeyResult } from '@shared/assistant/apiKeys';
import { nextCliStep, openCliTerminal, waitUntilReady } from '../assistant/cliSetup';

export interface AssistantSettingsFormOptions {
    invoke: (channel: IpcChannel, ...args: unknown[]) => Promise<unknown>;
}

/**
 * The assistant settings dialog's state: the settings being edited, which
 * provider's details are shown, and whether each provider is set up.
 *
 * Keys are saved the moment the user saves one, and never come back: only
 * their status does. The external endpoint applies as soon as it's switched
 * or its port changes. Everything else waits for Save.
 */
export class AssistantSettingsForm {
    //#region private
    private readonly invoke: AssistantSettingsFormOptions['invoke'];
    private readonly state = reactive({
        saved: null as AssistantSettings | null,
        draft: null as AssistantSettings | null,
        selected: 'ollama' as AssistantProviderId,
        keyInput: '',
        keys: null as KeysOverview | null,
        statuses: [] as ProviderStatus[],
        external: null as ExternalEndpointStatus | null,
        checking: false,
        saving: false,
        waiting: false,
    });
    private stopWaiting: (() => void) | null = null;
    private endpointQueue: Promise<void> = Promise.resolve();

    private static clone<T>(value: T): T {
        return JSON.parse(JSON.stringify(value));
    }

    private async refreshKeys(): Promise<void> {
        this.state.keys = await this.invoke(IpcChannel.ASSISTANT_KEY_STATUS) as KeysOverview;
    }

    private async refreshExternal(): Promise<void> {
        this.state.external = await this.invoke(IpcChannel.ASSISTANT_EXTERNAL_STATUS) as ExternalEndpointStatus;
    }

    private async persist(): Promise<IpcResult<AssistantSettings>> {
        const result = await this.invoke(IpcChannel.ASSISTANT_SAVE_SETTINGS, AssistantSettingsForm.clone(this.state.draft)) as IpcResult<AssistantSettings>;
        if (result.ok) this.state.saved = result.value;
        return result;
    }

    /** Saves the saved settings with only the draft's endpoint settings changed. */
    private async saveEndpoint(): Promise<IpcResult<AssistantSettings> | null> {
        const { saved, draft } = this.state;
        if (!saved || !draft || JSON.stringify(draft.external) === JSON.stringify(saved.external)) return null;
        const next = { ...AssistantSettingsForm.clone(saved), external: AssistantSettingsForm.clone(draft.external) };
        const result = await this.invoke(IpcChannel.ASSISTANT_SAVE_SETTINGS, next) as IpcResult<AssistantSettings>;
        if (result.ok) {
            this.state.saved = result.value;
            if (this.state.draft) this.state.draft.external = AssistantSettingsForm.clone(result.value.external);
        }
        await this.refreshExternal();
        return result;
    }
    //#endregion

    //#region constructor
    constructor(options: AssistantSettingsFormOptions) {
        this.invoke = options.invoke;
    }
    //#endregion

    //#region public
    public get draft(): AssistantSettings | null { return this.state.draft; }

    public get selected(): AssistantProviderId { return this.state.selected; }

    public get keyInput(): string { return this.state.keyInput; }
    public set keyInput(value: string) { this.state.keyInput = value; }

    public get keys(): KeysOverview | null { return this.state.keys; }

    public get external(): ExternalEndpointStatus | null { return this.state.external; }

    public get checking(): boolean { return this.state.checking; }

    public get saving(): boolean { return this.state.saving; }

    /** Waiting for the user to finish signing in or updating in a terminal. */
    public get waiting(): boolean { return this.state.waiting; }

    /** The provider the chat uses now. */
    public get inUse(): AssistantProviderId | undefined { return this.state.saved?.provider; }

    public statusOf(provider: AssistantProviderId): ProviderStatus | undefined {
        return this.state.statuses.find(s => s.provider === provider);
    }

    /** Starts editing a copy of the settings, showing the provider in use first. */
    public async open(settings: AssistantSettings): Promise<void> {
        this.state.saved = AssistantSettingsForm.clone(settings);
        this.state.draft = AssistantSettingsForm.clone(settings);
        this.state.selected = settings.provider;
        this.state.keyInput = '';
        await Promise.all([this.refreshKeys(), this.refreshExternal(), this.refreshStatuses()]);
    }

    public readonly select = (provider: AssistantProviderId): void => {
        if (provider !== this.state.selected) this.dispose();
        this.state.selected = provider;
        this.state.keyInput = '';
    };

    /** Checks every provider again. */
    public readonly refreshStatuses = async (): Promise<void> => {
        this.state.checking = true;
        try {
            this.state.statuses = await this.invoke(IpcChannel.ASSISTANT_PROVIDER_STATUS) as ProviderStatus[];
        } finally {
            this.state.checking = false;
        }
    };

    /**
     * Checks a CLI again, first saving a location the user just typed, so the
     * check is of the CLI they pointed at. Returns the saved settings when it saved.
     */
    public readonly recheckCli = async (): Promise<IpcResult<AssistantSettings> | null> => {
        const provider = this.state.selected;
        const draft = this.state.draft;
        let result: IpcResult<AssistantSettings> | null = null;
        if (draft && isCliProvider(provider) && draft.cli[provider].path !== this.state.saved?.cli[provider].path) {
            result = await this.persist();
        }
        await this.refreshStatuses();
        return result;
    };

    /**
     * Opens a terminal for the selected CLI to sign in or update, then checks
     * every few seconds until it's ready. Resolves with the terminal's result
     * at once, and calls `onReady` when the CLI is ready.
     */
    public async openTerminal(action: CliTerminalAction, onReady: () => void): Promise<IpcResult<null>> {
        const provider = this.state.selected;
        if (!isCliProvider(provider)) return { ok: false, error: 'Not a CLI.' };
        const result = await openCliTerminal(this.invoke, provider, action);
        if (!result.ok) return result;

        this.dispose();
        const wait = waitUntilReady(async () => {
            await this.refreshStatuses();
            const status = this.statusOf(provider);
            return status?.kind === 'cli' && !nextCliStep(provider, status.cli);
        });
        this.stopWaiting = wait.stop;
        this.state.waiting = true;
        void wait.done.then(ready => {
            if (this.stopWaiting !== wait.stop) return;
            this.stopWaiting = null;
            this.state.waiting = false;
            if (ready) onReady();
        });
        return result;
    }

    /** Stops waiting on a terminal. */
    public dispose(): void {
        this.stopWaiting?.();
        this.stopWaiting = null;
        this.state.waiting = false;
    }

    public async saveKey(provider: KeyedProvider, allowInsecure = false): Promise<SaveKeyResult> {
        const result = await this.invoke(IpcChannel.ASSISTANT_SAVE_KEY, provider, this.state.keyInput, allowInsecure) as SaveKeyResult;
        if (result.ok) {
            this.state.keyInput = '';
            await Promise.all([this.refreshKeys(), this.refreshStatuses()]);
        }
        return result;
    }

    public async removeKey(provider: KeyedProvider): Promise<void> {
        await this.invoke(IpcChannel.ASSISTANT_REMOVE_KEY, provider);
        await Promise.all([this.refreshKeys(), this.refreshStatuses()]);
    }

    /** Saves everything but keys. */
    public async save(): Promise<IpcResult<AssistantSettings>> {
        this.state.saving = true;
        try {
            const result = await this.persist();
            if (result.ok) await Promise.all([this.refreshExternal(), this.refreshStatuses()]);
            return result;
        } finally {
            this.state.saving = false;
        }
    }

    /**
     * Saves the external endpoint's settings on their own, so turning it on
     * starts it at once and shows its command. Other edits still wait for Save.
     * Returns null when the endpoint's settings didn't change.
     */
    public readonly applyEndpoint = (): Promise<IpcResult<AssistantSettings> | null> => {
        // One at a time, so quick toggles are saved in the order they were made.
        const next = this.endpointQueue.then(() => this.saveEndpoint());
        this.endpointQueue = next.then(() => undefined, () => undefined);
        return next;
    };

    public async regenerateToken(): Promise<void> {
        this.state.external = await this.invoke(IpcChannel.ASSISTANT_EXTERNAL_REGENERATE) as ExternalEndpointStatus;
    }
    //#endregion
}
