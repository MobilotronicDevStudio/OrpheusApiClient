/**
 * The chat providers and agent backends the assistant can use. API providers
 * use their own official SDK with a key from the key store; CLI backends run
 * the user's own installed CLI.
 */
import path from 'node:path';
import { CLI_PROVIDERS, type AssistantSettings, type CliProviderId, type CliTerminalAction, type ProviderStatus } from '../../../shared/assistant/assistantSettings';
import { KEYED_PROVIDERS } from '../../../shared/assistant/apiKeys';
import type { ChatProvider } from '../../../shared/assistant/llm/chatProvider';
import type { AgentBackend } from '../../../shared/assistant/llm/agentBackend';
import type { KeyStore } from '../keyStore';
import { OllamaProvider } from './ollamaProvider';
import { AnthropicProvider } from './anthropicProvider';
import { OpenAIProvider } from './openAIProvider';
import { GeminiProvider } from './geminiProvider';
import { ClaudeCodeAgent } from '../agents/claudeCodeAgent';
import { CodexAgent, type CodexConversation } from '../agents/codexAgent';
import { CopilotAgent } from '../agents/copilotAgent';
import type { CopilotConversation } from '../agents/copilotConversation';
import { RunningConversations } from '../agents/runningConversations';
import type { CliAgent } from '../agents/cliAgent';
import type { CliHost } from '../agents/cliHost';
import { LocalCliHost } from '../agents/localCliHost';
import { Wsl } from '../agents/wsl';
import { WslCliHost, type McpBridgeProgram } from '../agents/wslCliHost';
import { TerminalLauncher } from '../agents/terminalLauncher';

export interface ProviderEnvironment {
    /** A folder Orpheus owns, under which each CLI gets its own empty working folder. */
    cliWorkRoot: string;
    /** Connects CLIs in WSL to Orpheus's tools. */
    mcpBridge: McpBridgeProgram;
}

/** How long to wait for Ollama before calling it not running. */
const OLLAMA_CHECK_MS = 3_000;

/** Builds the provider the settings select, and checks how each is set up. */
export class AssistantProviders {
    //#region private
    private readonly keys: KeyStore;
    private readonly environment: ProviderEnvironment;
    private readonly codexConversations = new RunningConversations<CodexConversation>();
    private readonly copilotConversations = new RunningConversations<CopilotConversation>();

    private static ollama(settings: AssistantSettings): OllamaProvider {
        return new OllamaProvider({ host: settings.ollama.host, contextSize: settings.ollama.contextSize });
    }

    private static async ollamaRunning(settings: AssistantSettings): Promise<boolean> {
        const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), OLLAMA_CHECK_MS));
        return Promise.race([AssistantProviders.ollama(settings).listModels(), timeout]).then(() => true, () => false);
    }

    private cliHost(provider: CliProviderId, settings: AssistantSettings): CliHost {
        const { path: localPath, wsl } = settings.cli[provider];
        return wsl.distro && process.platform === 'win32'
            ? new WslCliHost({ distro: wsl.distro, path: wsl.path, workDirName: provider, bridge: this.environment.mcpBridge })
            : new LocalCliHost({ path: localPath, workDir: path.join(this.environment.cliWorkRoot, provider) });
    }

    private cliAgent(provider: CliProviderId, settings: AssistantSettings): CliAgent {
        switch (provider) {
            case 'claude-code':
                return new ClaudeCodeAgent(this.cliHost(provider, settings));
            case 'codex':
                return new CodexAgent(this.cliHost(provider, settings), this.codexConversations);
            case 'copilot':
                return new CopilotAgent(this.cliHost(provider, settings), this.copilotConversations);
        }
    }
    //#endregion

    //#region constructor
    constructor(keys: KeyStore, environment: ProviderEnvironment) {
        this.keys = keys;
        this.environment = environment;
    }
    //#endregion

    //#region public
    /**
     * @throws ProviderError when a cloud provider is selected but no key is set,
     * with a message telling the user where to add one.
     */
    public create(settings: AssistantSettings): ChatProvider | AgentBackend {
        switch (settings.provider) {
            case 'anthropic':
                return new AnthropicProvider({ apiKey: this.keys.getKey('anthropic') });
            case 'openai':
                return new OpenAIProvider({ apiKey: this.keys.getKey('openai') });
            case 'gemini':
                return new GeminiProvider({ apiKey: this.keys.getKey('gemini') });
            case 'claude-code':
            case 'codex':
            case 'copilot':
                return this.cliAgent(settings.provider, settings);
            case 'ollama':
            default:
                return AssistantProviders.ollama(settings);
        }
    }

    /**
     * Opens a terminal running a CLI's sign-in or update, for the user to finish
     * there themselves.
     *
     * @throws ProviderError when the CLI isn't installed; Error when no terminal opens.
     */
    public async openTerminal(provider: CliProviderId, action: CliTerminalAction, settings: AssistantSettings): Promise<void> {
        return TerminalLauncher.open(await this.cliAgent(provider, settings).terminalCommand(action));
    }

    /** The WSL distributions a CLI can run in; none outside Windows. */
    public async wslDistributions(): Promise<string[]> {
        return process.platform === 'win32' ? new Wsl().distributions() : [];
    }

    /** Whether every provider is set up, checked side by side. */
    public statuses(settings: AssistantSettings): Promise<ProviderStatus[]> {
        return Promise.all<ProviderStatus>([
            ...CLI_PROVIDERS.map(async provider => ({
                provider, kind: 'cli' as const, cli: await this.cliAgent(provider, settings).status(),
            })),
            ...KEYED_PROVIDERS.map(provider => ({ provider, kind: 'key' as const, key: this.keys.status(provider) })),
            AssistantProviders.ollamaRunning(settings).then(running => ({ provider: 'ollama' as const, kind: 'local' as const, running })),
        ]);
    }
    //#endregion
}
