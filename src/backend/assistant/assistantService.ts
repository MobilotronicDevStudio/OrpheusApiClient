/**
 * The in-app assistant: its settings, the provider they select, the chat
 * session, the stored API keys and the external endpoint the settings turn
 * on. The IPC handlers route the renderer's calls here.
 */
import {
    normalizeSettings,
    selectedModel,
    type AssistantModelOption,
    type AssistantSettings,
    type AssistantTurnOutcome,
    type CliProviderId,
    type CliTerminalAction,
    type ExternalEndpointStatus,
    type ProviderStatus,
} from '../../shared/assistant/assistantSettings';
import { KEYED_PROVIDERS, type KeyedProvider, type KeysOverview, type KeyStatus, type SaveKeyResult } from '../../shared/assistant/apiKeys';
import type { AgentEvent, ChatProvider } from '../../shared/assistant/llm/chatProvider';
import type { AgentBackend } from '../../shared/assistant/llm/agentBackend';
import { ChatSession } from './chatSession';
import type { AppAssistantServers } from '.';
import { ExternalEndpoint } from './externalEndpoint';
import type { EndpointToken } from './endpointToken';
import type { KeyStore } from './keyStore';
import type { AssistantProviders } from './providers';
import type { DataFile } from '../storage/dataFile';

export interface AssistantServiceOptions {
    /** Where the settings are kept. */
    settings: DataFile;
    keys: KeyStore;
    servers: AppAssistantServers;
    /** The external endpoint's access token. */
    token: EndpointToken;
    providers: AssistantProviders;
}

export class AssistantService {
    //#region private
    private readonly settingsFile: DataFile;
    private readonly keys: KeyStore;
    private readonly servers: AppAssistantServers;
    private readonly external: ExternalEndpoint;
    private readonly providers: AssistantProviders;
    private loaded: AssistantSettings | null = null;
    private provider: Promise<ChatProvider | AgentBackend> | null = null;
    private session: ChatSession | null = null;
    /** Where the session's events go: the renderer that sent the last message. */
    private listener: ((event: AgentEvent) => void) | null = null;

    /** The settings, read from their file the first time they're needed. */
    private get current(): AssistantSettings {
        if (this.loaded) return this.loaded;
        try {
            const text = this.settingsFile.read();
            this.loaded = normalizeSettings(text ? JSON.parse(text) : {});
        } catch (error) {
            console.error('Failed to read assistant settings:', error);
            this.loaded = normalizeSettings({});
        }
        return this.loaded;
    }

    /**
     * The provider for the current settings and keys. Dropped whenever either
     * changes, and rebuilt on next use; rejects with a ProviderError asking for a
     * key when a cloud provider is chosen without one.
     */
    private currentProvider(): Promise<ChatProvider | AgentBackend> {
        if (this.provider) return this.provider;
        const provider = this.providers.create(this.current);
        this.provider = provider;
        provider.catch(() => {
            if (this.provider === provider) this.dropProvider();
        });
        return provider;
    }

    private currentSession(): ChatSession {
        this.session ??= new ChatSession({
            createServer: options => this.servers.create(() => this.current.approvalMode, options),
            provider: () => this.currentProvider(),
            model: () => selectedModel(this.current),
            emit: event => this.listener?.(event),
        });
        return this.session;
    }

    /** The next turn or model listing builds the provider again, with whatever changed. */
    private dropProvider(): void {
        this.provider = null;
    }
    //#endregion

    //#region constructor
    constructor(options: AssistantServiceOptions) {
        this.settingsFile = options.settings;
        this.keys = options.keys;
        this.servers = options.servers;
        this.providers = options.providers;
        // The approval setting is read live, so changing it applies to connected clients at once.
        this.external = new ExternalEndpoint(options.token, () => this.servers.create(() => this.current.approvalMode));
    }
    //#endregion

    //#region public
    public static isKeyedProvider(value: unknown): value is KeyedProvider {
        return typeof value === 'string' && (KEYED_PROVIDERS as readonly string[]).includes(value);
    }

    public get settings(): AssistantSettings {
        return this.current;
    }

    /** Starts what the settings turn on: the external endpoint. */
    public start(): Promise<void> {
        return this.external.apply(this.current);
    }

    public stop(): Promise<void> {
        return this.external.stop();
    }

    /** Saves the settings and applies them. Throws when they can't be saved. */
    public async saveSettings(next: unknown): Promise<AssistantSettings> {
        const normalized = normalizeSettings(next);
        this.settingsFile.write(JSON.stringify(normalized, null, 2));
        const providerChanged = normalized.provider !== this.current.provider
            || JSON.stringify(normalized.ollama) !== JSON.stringify(this.current.ollama)
            || JSON.stringify(normalized.cli) !== JSON.stringify(this.current.cli);
        this.loaded = normalized;
        if (providerChanged) this.dropProvider();
        // Turning the external endpoint on or off, or moving its port, applies at once.
        await this.external.apply(this.current);
        return this.current;
    }

    public async externalStatus(): Promise<ExternalEndpointStatus> {
        await this.external.apply(this.current);
        return this.external.status(this.current);
    }

    public async regenerateToken(): Promise<ExternalEndpointStatus> {
        await this.external.regenerateToken(this.current);
        return this.external.status(this.current);
    }

    public providerStatuses(): Promise<ProviderStatus[]> {
        // A check usually follows the user fixing something (signing in, updating a CLI);
        // drop the provider so its next use sees the change too.
        this.dropProvider();
        return this.providers.statuses(this.current);
    }

    public openCliTerminal(provider: CliProviderId, action: CliTerminalAction): Promise<void> {
        return this.providers.openTerminal(provider, action, this.current);
    }

    public wslDistributions(): Promise<string[]> {
        return this.providers.wslDistributions();
    }

    public async listModels(): Promise<AssistantModelOption[]> {
        return (await this.currentProvider()).listModels();
    }

    /** Sends a message; the turn's events go to `listener`. */
    public send(text: string, listener: (event: AgentEvent) => void): Promise<AssistantTurnOutcome> {
        this.listener = listener;
        return this.currentSession().send(text);
    }

    public stopTurn(): void {
        this.session?.stop();
    }

    public async reset(): Promise<void> {
        await this.session?.reset();
    }

    /** What the renderer may know about the keys: whether each is set, never the key. */
    public async keysOverview(): Promise<KeysOverview> {
        return { capability: await this.keys.capability(), keys: await Promise.all(KEYED_PROVIDERS.map(p => this.keys.status(p))) };
    }

    public async saveKey(provider: KeyedProvider, key: string, allowInsecure: boolean): Promise<SaveKeyResult> {
        const result = await this.keys.save(provider, key, { allowInsecure });
        if (result.ok) this.dropProvider();
        return result;
    }

    public async removeKey(provider: KeyedProvider): Promise<KeyStatus> {
        const status = await this.keys.remove(provider);
        this.dropProvider();
        return status;
    }
    //#endregion
}
