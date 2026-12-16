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
        distributions: [] as string[],
        checking: false,
        saving: false,
        waiting: false,
    });
    private stopWaiting: (() => void) | null = null;
    private saves: Promise<void> = Promise.resolve();
    private lastCheck = 0;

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

    private async refreshDistributions(): Promise<void> {
        this.state.distributions = await this.invoke(IpcChannel.ASSISTANT_WSL_DISTRIBUTIONS) as string[];
    }

    /** Saves the saved settings with only one part of the draft changed; null when it didn't change. */
    private async savePart(part: 'external' | 'cli'): Promise<IpcResult<AssistantSettings> | null> {
        const { saved, draft } = this.state;
        if (!saved || !draft || JSON.stringify(draft[part]) === JSON.stringify(saved[part])) return null;
        const next = { ...AssistantSettingsForm.clone(saved), [part]: AssistantSettingsForm.clone(draft[part]) };
        const result = await this.invoke(IpcChannel.ASSISTANT_SAVE_SETTINGS, next) as IpcResult<AssistantSettings>;
        if (result.ok) {
            this.state.saved = result.value;
            if (this.state.draft) Object.assign(this.state.draft, { [part]: AssistantSettingsForm.clone(result.value[part]) });
        }
        return result;
    }

    /** One at a time, so quick changes are saved in the order they were made. */
    private enqueue<T>(save: () => Promise<T>): Promise<T> {
        const next = this.saves.then(save);
        this.saves = next.then(() => undefined, () => undefined);
        return next;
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

    /** The WSL distributions a CLI can run in; none outside Windows. */
    public get distributions(): string[] { return this.state.distributions; }

    /** The selected CLI's location where it runs: on this computer, or in its WSL distribution. */
    public get cliPath(): string {
        const { draft, selected } = this.state;
        if (!draft || !isCliProvider(selected)) return '';
        const location = draft.cli[selected];
        return location.wsl.distro ? location.wsl.path : location.path;
    }
    public set cliPath(value: string) {
        const { draft, selected } = this.state;
        if (!draft || !isCliProvider(selected)) return;
        const location = draft.cli[selected];
        if (location.wsl.distro) location.wsl.path = value;
        else location.path = value;
    }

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
        await Promise.all([this.refreshKeys(), this.refreshExternal(), this.refreshDistributions(), this.refreshStatuses()]);
    }

    public readonly select = (provider: AssistantProviderId): void => {
        if (provider !== this.state.selected) this.dispose();
        this.state.selected = provider;
        this.state.keyInput = '';
    };

    /** Checks every provider again. */
    public readonly refreshStatuses = async (): Promise<void> => {
        const check = ++this.lastCheck;
        this.state.checking = true;
        try {
            const statuses = await this.invoke(IpcChannel.ASSISTANT_PROVIDER_STATUS) as ProviderStatus[];
            // Starting WSL can take longer than a later check elsewhere: only the latest counts.
            if (check === this.lastCheck) this.state.statuses = statuses;
        } finally {
            if (check === this.lastCheck) this.state.checking = false;
        }
    };

    /**
     * Checks a CLI again, first saving where the user just said it is, so the
     * check is of the CLI they pointed at. Other edits still wait for Save.
     * Returns the saved settings when it saved.
     */
    public readonly recheckCli = async (): Promise<IpcResult<AssistantSettings> | null> => {
        const result = await this.enqueue(() => this.savePart('cli'));
        await this.refreshStatuses();
        return result;
    };

    /** Moves the selected CLI to a WSL distribution, or to this computer when empty, and checks it there. */
    public readonly runCliIn = async (distro: string): Promise<IpcResult<AssistantSettings> | null> => {
        const { draft, selected } = this.state;
        if (!draft || !isCliProvider(selected)) return null;
        this.dispose();
        draft.cli[selected].wsl.distro = distro;
        this.state.statuses = this.state.statuses.filter(s => s.provider !== selected);
        return this.recheckCli();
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
        return this.enqueue(async () => {
            const result = await this.savePart('external');
            if (result) await this.refreshExternal();
            return result;
        });
    };

    public async regenerateToken(): Promise<void> {
        this.state.external = await this.invoke(IpcChannel.ASSISTANT_EXTERNAL_REGENERATE) as ExternalEndpointStatus;
    }
    //#endregion
}
