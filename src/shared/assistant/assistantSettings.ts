/**
 * The assistant's user settings, and the events and results that cross IPC
 * between the chat panel and the main-process chat session.
 */
import type { AgentEvent, AgentStopReason, ModelInfo } from './llm/chatProvider';
import type { KeyedProvider, KeyStatus } from './apiKeys';

export type ApprovalMode = 'ask' | 'allowAll';

/**
 * Coding-agent CLIs the user has installed and signed in to with their own
 * subscription. Orpheus runs them; it never handles their sign-in.
 */
export type CliProviderId = 'claude-code' | 'codex' | 'copilot';

export const CLI_PROVIDERS: readonly CliProviderId[] = ['claude-code', 'codex', 'copilot'];

export interface CliLocation {
    /** Where the CLI is on this computer; empty to find it on the PATH. */
    path: string;
    wsl: {
        /** The WSL distribution to run the CLI in; empty to run it on this computer. */
        distro: string;
        /** Where the CLI is in the distribution; empty to find it. */
        path: string;
    };
}

/** Steps only the user can take with a CLI, in a terminal of their own. */
export type CliTerminalAction = 'signIn' | 'update';

/**
 * Each CLI's program, and its arguments for each step. Orpheus runs these in
 * a terminal for the user, and shows them in hints for typing by hand.
 */
export const CLI_PROGRAMS: Record<CliProviderId, { program: string } & Record<CliTerminalAction, readonly string[]>> = {
    'claude-code': { program: 'claude', signIn: ['auth', 'login'], update: ['update'] },
    codex: { program: 'codex', signIn: ['login'], update: ['update'] },
    copilot: { program: 'copilot', signIn: ['login'], update: ['update'] },
};

/** A step as the user would type it, e.g. "claude auth login". */
export function cliCommandLine(provider: CliProviderId, action: CliTerminalAction): string {
    const cli = CLI_PROGRAMS[provider];
    return [cli.program, ...cli[action]].join(' ');
}

/**
 * Providers the panel can use. Ollama runs locally, the API providers need an
 * API key, and the CLI providers use the user's own installed CLI.
 */
export type AssistantProviderId = 'ollama' | 'anthropic' | 'openai' | 'gemini' | CliProviderId;

export const ASSISTANT_PROVIDERS: readonly AssistantProviderId[] = ['ollama', 'anthropic', 'openai', 'gemini', ...CLI_PROVIDERS];

export function isCliProvider(provider: string): provider is CliProviderId {
    return (CLI_PROVIDERS as readonly string[]).includes(provider);
}

/** How a provider is paid for, which is how the panel and the settings group them. */
export type ProviderGroup = 'subscription' | 'apiKey' | 'local';

export const PROVIDER_GROUPS: readonly { group: ProviderGroup; providers: readonly AssistantProviderId[] }[] = [
    { group: 'subscription', providers: CLI_PROVIDERS },
    { group: 'apiKey', providers: ['anthropic', 'openai', 'gemini'] },
    { group: 'local', providers: ['ollama'] },
];

export interface AssistantSettings {
    provider: AssistantProviderId;
    /**
     * The chosen model for each provider, so switching provider and back keeps
     * each choice. Empty until the user (or first-run defaulting) picks one.
     */
    models: Record<AssistantProviderId, string>;
    approvalMode: ApprovalMode;
    ollama: {
        host: string;
        /** Context window in tokens; see DEFAULT_OLLAMA_CONTEXT. */
        contextSize: number;
    };
    /** Serving the MCP server to AI tools outside Orpheus. Off unless the user turns it on. */
    external: {
        enabled: boolean;
        port: number;
    };
    /** Where each CLI runs. */
    cli: Record<CliProviderId, CliLocation>;
}

/** Matches DEFAULT_EXTERNAL_PORT in the main process. */
const DEFAULT_EXTERNAL_PORT = 47_319;

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = {
    provider: 'ollama',
    models: { ollama: '', anthropic: '', openai: '', gemini: '', 'claude-code': '', codex: '', copilot: '' },
    approvalMode: 'ask',
    ollama: { host: 'http://127.0.0.1:11434', contextSize: 16_384 },
    external: { enabled: false, port: DEFAULT_EXTERNAL_PORT },
    cli: {
        'claude-code': { path: '', wsl: { distro: '', path: '' } },
        codex: { path: '', wsl: { distro: '', path: '' } },
        copilot: { path: '', wsl: { distro: '', path: '' } },
    },
};

export function normalizeSettings(value: unknown): AssistantSettings {
    const input = (value && typeof value === 'object' ? value : {}) as Partial<AssistantSettings>;
    const ollama = (input.ollama && typeof input.ollama === 'object' ? input.ollama : {}) as Partial<AssistantSettings['ollama']>;
    const external = (input.external && typeof input.external === 'object' ? input.external : {}) as Partial<AssistantSettings['external']>;
    return {
        provider: ASSISTANT_PROVIDERS.includes(input.provider as AssistantProviderId)
            ? input.provider as AssistantProviderId
            : DEFAULT_ASSISTANT_SETTINGS.provider,
        models: normalizeModels(input),
        approvalMode: input.approvalMode === 'allowAll' ? 'allowAll' : 'ask',
        ollama: {
            host: typeof ollama.host === 'string' && ollama.host.trim() ? ollama.host.trim() : DEFAULT_ASSISTANT_SETTINGS.ollama.host,
            contextSize: typeof ollama.contextSize === 'number' && ollama.contextSize >= 2048
                ? Math.floor(ollama.contextSize)
                : DEFAULT_ASSISTANT_SETTINGS.ollama.contextSize,
        },
        external: {
            enabled: external.enabled === true,
            port: Number.isInteger(external.port) && external.port! >= 1024 && external.port! <= 65_535
                ? external.port!
                : DEFAULT_ASSISTANT_SETTINGS.external.port,
        },
        cli: normalizeCli(input.cli),
    };
}

function normalizeCli(value: unknown): AssistantSettings['cli'] {
    const stored = (value && typeof value === 'object' ? value : {}) as Record<string, { path?: unknown; wsl?: { distro?: unknown; path?: unknown } } | undefined>;
    const text = (field: unknown) => (typeof field === 'string' ? field.trim() : '');
    const cli = {} as AssistantSettings['cli'];
    for (const provider of CLI_PROVIDERS) {
        const location = stored[provider];
        cli[provider] = {
            path: text(location?.path),
            wsl: {
                distro: text(location?.wsl?.distro),
                path: text(location?.wsl?.path),
            },
        };
    }
    return cli;
}

/**
 * Reads the per-provider models, carrying over the single `model` field that
 * settings files written before multiple providers used for Ollama.
 */
function normalizeModels(input: Partial<AssistantSettings> & { model?: unknown }): AssistantSettings['models'] {
    const models = { ...DEFAULT_ASSISTANT_SETTINGS.models };
    const stored = input.models && typeof input.models === 'object' ? input.models as Record<string, unknown> : {};
    for (const provider of ASSISTANT_PROVIDERS) {
        if (typeof stored[provider] === 'string') models[provider] = stored[provider] as string;
    }
    if (!models.ollama && typeof input.model === 'string') models.ollama = input.model;
    return models;
}

export function selectedModel(settings: AssistantSettings): string {
    return settings.models[settings.provider];
}

export interface ExternalEndpointStatus {
    enabled: boolean;
    running: boolean;
    url?: string;
    error?: string;
    /** Ready-to-paste registration for Claude Code. Contains the token. */
    claudeCommand?: string;
    /** The same, as JSON for clients configured by file (Claude Desktop, Cursor, VS Code). */
    jsonConfig?: string;
    /** False when the OS cannot store the token securely, so it changes on every start. */
    tokenPersisted: boolean;
}

/** What the settings dialog may know about an installed CLI. */
export type CliStatus =
    | { provider: CliProviderId; distro?: string; installed: false; error: string }
    | {
        provider: CliProviderId;
        /** The WSL distribution it runs in; absent on this computer. */
        distro?: string;
        installed: true;
        path: string;
        version: string;
        /** False when the version is older than Orpheus supports; `error` says which is needed. */
        supported: boolean;
        signedIn: boolean;
        /** The subscription the CLI reports, e.g. "pro". Never the account's name or email. */
        plan?: string;
        error?: string;
    };

/** Whether a provider is set up, in the shape each kind of provider has. */
export type ProviderStatus =
    | { provider: CliProviderId; kind: 'cli'; cli: CliStatus }
    | { provider: KeyedProvider; kind: 'key'; key: KeyStatus }
    | { provider: 'ollama'; kind: 'local'; running: boolean };

/** Main → renderer while a turn runs. */
export type AssistantEventMessage = AgentEvent;

export interface AssistantTurnOutcome {
    stopReason: AgentStopReason;
    error?: string;
}

export type AssistantModelOption = ModelInfo;

/** Results that can fail carry their error instead of rejecting across IPC. */
export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string };
