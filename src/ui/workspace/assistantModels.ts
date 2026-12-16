import { reactive } from 'vue';
import { IpcChannel } from '@shared/types/ipc';
import {
    isCliProvider,
    selectedModel,
    type AssistantModelOption,
    type AssistantProviderId,
    type AssistantSettings,
    type IpcResult,
    type CliTerminalAction,
    type ProviderStatus,
} from '@shared/assistant/assistantSettings';
import { cliPlaces, nextCliStep, openCliTerminal, waitUntilReady } from '../assistant/cliSetup';
import { preferredModel } from '@shared/assistant/llm/modelCatalog';

export interface AssistantModelsOptions {
    invoke: (channel: IpcChannel, ...args: unknown[]) => Promise<unknown>;
}

/**
 * The assistant's settings as the panel uses them: which provider and model
 * are chosen, and the models the provider offers.
 */
export class AssistantModels {
    //#region private
    private readonly invoke: AssistantModelsOptions['invoke'];
    private readonly state = reactive({
        settings: null as AssistantSettings | null,
        models: [] as AssistantModelOption[],
        error: null as string | null,
        loading: false,
        statuses: [] as ProviderStatus[],
        distributions: [] as string[],
        waiting: false,
    });
    private initializing: Promise<void> | null = null;
    private stopWaiting: (() => void) | null = null;

    /** Whether the provider in use is a CLI with nothing left for the user to do. */
    private cliReady(): boolean {
        const provider = this.state.settings?.provider;
        if (!provider || !isCliProvider(provider)) return true;
        const status = this.statusOf(provider);
        return status?.kind === 'cli' && !nextCliStep(provider, status.cli);
    }

    private async loadDistributions(): Promise<void> {
        this.state.distributions = await this.invoke(IpcChannel.ASSISTANT_WSL_DISTRIBUTIONS) as string[];
    }

    private async save(next: AssistantSettings): Promise<void> {
        const result = await this.invoke(IpcChannel.ASSISTANT_SAVE_SETTINGS, JSON.parse(JSON.stringify(next))) as IpcResult<AssistantSettings>;
        if (result.ok) this.state.settings = result.value;
    }

    /**
     * Whether the saved model is still offered. A saved alias such as
     * claude-haiku-4-5 is listed by its dated id (claude-haiku-4-5-20251001);
     * it is the same model and must be kept.
     */
    private static isOffered(saved: string, models: AssistantModelOption[]): boolean {
        return models.some(m => m.supportsTools && (m.id === saved || (!!saved && m.id.startsWith(`${saved}-`))));
    }

    /** Replaces a saved model that is really gone with the cheapest one. */
    private async keepChoiceValid(models: AssistantModelOption[]): Promise<void> {
        const current = this.state.settings;
        if (!current || AssistantModels.isOffered(selectedModel(current), models)) return;
        const pick = preferredModel(current.provider, models);
        if (pick) await this.save({ ...current, models: { ...current.models, [current.provider]: pick } });
    }
    //#endregion

    //#region constructor
    constructor(options: AssistantModelsOptions) {
        this.invoke = options.invoke;
    }
    //#endregion

    //#region public
    /** The saved settings; null until loaded. */
    public get settings(): AssistantSettings | null { return this.state.settings; }

    public get models(): AssistantModelOption[] { return this.state.models; }

    public get error(): string | null { return this.state.error; }

    public get loading(): boolean { return this.state.loading; }

    /** Waiting for the user to finish signing in or updating in a terminal. */
    public get waiting(): boolean { return this.state.waiting; }

    /** Whether each provider is set up; empty until checked. */
    public get statuses(): ProviderStatus[] { return this.state.statuses; }

    public statusOf(provider: AssistantProviderId): ProviderStatus | undefined {
        return this.state.statuses.find(s => s.provider === provider);
    }

    /**
     * Where a provider's CLI runs: a WSL distribution, or this computer when
     * empty. Undefined when there is no choice of place to tell apart.
     */
    public placeOf(provider: AssistantProviderId): string | undefined {
        const { settings, distributions } = this.state;
        if (!settings || !isCliProvider(provider)) return undefined;
        const { distro } = settings.cli[provider].wsl;
        return cliPlaces(distro, distributions).length ? distro : undefined;
    }

    /** Whether `next` moves the CLI in use into WSL or out of it, where its conversation can't follow. */
    public isMovedBy(next: AssistantSettings): boolean {
        const { settings } = this.state;
        if (!settings || !isCliProvider(settings.provider)) return false;
        return settings.cli[settings.provider].wsl.distro !== next.cli[settings.provider].wsl.distro;
    }

    /** The chosen model's id; empty when none is chosen. */
    public get current(): string {
        return this.state.settings ? selectedModel(this.state.settings) : '';
    }

    public get currentInfo(): AssistantModelOption | null {
        return this.state.models.find(m => m.id === this.current) ?? null;
    }

    /** Loads the settings and the models once; later calls wait for the same load. */
    public initialize(): Promise<void> {
        this.initializing ??= (async () => {
            this.state.settings = await this.invoke(IpcChannel.ASSISTANT_GET_SETTINGS) as AssistantSettings;
            await Promise.all([this.loadModels(), this.loadStatuses(), this.loadDistributions()]);
        })();
        return this.initializing;
    }

    /** Lists the provider's models, and moves off a saved model that is no longer offered. */
    public readonly loadModels = async (): Promise<void> => {
        this.state.loading = true;
        this.state.error = null;
        try {
            const result = await this.invoke(IpcChannel.ASSISTANT_LIST_MODELS) as IpcResult<AssistantModelOption[]>;
            if (!result.ok) {
                this.state.error = result.error;
                this.state.models = [];
                return;
            }
            this.state.models = result.value;
            await this.keepChoiceValid(result.value);
        } finally {
            this.state.loading = false;
        }
    };

    /** Checks every provider again: after a key or a CLI changed, or when the picker opens. */
    public readonly loadStatuses = async (): Promise<void> => {
        this.state.statuses = await this.invoke(IpcChannel.ASSISTANT_PROVIDER_STATUS) as ProviderStatus[];
    };

    /** Checks the providers again and reloads the models: after the user fixed something. */
    public readonly recheck = async (): Promise<void> => {
        await this.loadStatuses();
        await this.loadModels();
    };

    /**
     * Opens a terminal for the CLI in use to sign in or update, then checks
     * every few seconds until it's ready, and loads its models.
     */
    public readonly openTerminal = async (action: CliTerminalAction): Promise<IpcResult<null>> => {
        const provider = this.state.settings?.provider;
        if (!provider || !isCliProvider(provider)) return { ok: false, error: 'The provider in use is not a CLI.' };
        const result = await openCliTerminal(this.invoke, provider, action);
        if (!result.ok) return result;

        this.stopWaiting?.();
        const wait = waitUntilReady(async () => {
            await this.loadStatuses();
            return this.cliReady();
        });
        this.stopWaiting = wait.stop;
        this.state.waiting = true;
        void wait.done.then(async ready => {
            if (this.stopWaiting !== wait.stop) return;
            this.stopWaiting = null;
            this.state.waiting = false;
            if (ready) await this.loadModels();
        });
        return result;
    };

    /** Stops waiting on a terminal. */
    public dispose(): void {
        this.stopWaiting?.();
        this.stopWaiting = null;
        this.state.waiting = false;
    }

    public readonly selectProvider = async (provider: AssistantProviderId): Promise<void> => {
        if (!this.state.settings || provider === this.state.settings.provider) return;
        this.dispose();
        this.state.models = [];
        await this.save({ ...this.state.settings, provider });
        await this.loadModels();
    };

    public readonly selectModel = async (model: string): Promise<void> => {
        if (!this.state.settings) return;
        await this.save({ ...this.state.settings, models: { ...this.state.settings.models, [this.state.settings.provider]: model } });
    };

    public readonly settingsSaved = (next: AssistantSettings): void => {
        this.state.settings = next;
        void this.loadModels();
        void this.loadStatuses();
        void this.loadDistributions();
    };
    //#endregion
}
