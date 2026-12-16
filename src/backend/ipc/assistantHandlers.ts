import { ipcMain } from 'electron';
import { IpcChannel } from '../../shared/types/ipc';
import {
    isCliProvider,
    type AssistantModelOption,
    type AssistantSettings,
    type AssistantTurnOutcome,
    type ExternalEndpointStatus,
    type IpcResult,
    type ProviderStatus,
} from '../../shared/assistant/assistantSettings';
import type { KeysOverview, KeyStatus, SaveKeyResult } from '../../shared/assistant/apiKeys';
import { AssistantService } from '../assistant/assistantService';
import type { KnownOrigins } from '../assistant/knownOrigins';
import type { WindowStateBridge } from '../assistant/bridge';
import { IpcCommon } from './ipcCommon';

/** The assistant's channels: settings, chat, API keys and the external endpoint. */
export class AssistantHandlers {
    //#region private
    private readonly assistant: AssistantService;
    private readonly origins: KnownOrigins;
    private readonly bridge: WindowStateBridge;

    private registerSettings(): void {
        ipcMain.handle(IpcChannel.ASSISTANT_GET_SETTINGS, (): AssistantSettings => this.assistant.settings);
        ipcMain.handle(IpcChannel.ASSISTANT_SAVE_SETTINGS, (_event, next: unknown): Promise<IpcResult<AssistantSettings>> =>
            IpcCommon.attempt(() => this.assistant.saveSettings(next)),
        );

        ipcMain.handle(IpcChannel.ASSISTANT_KNOWN_ORIGINS, (): string[] => this.origins.list());
        ipcMain.handle(IpcChannel.ASSISTANT_ADD_KNOWN_ORIGINS, (_event, origins: unknown): string[] => this.origins.add(origins));
    }

    /** The external MCP endpoint, for Claude Code and other AI tools. */
    private registerExternal(): void {
        ipcMain.handle(IpcChannel.ASSISTANT_EXTERNAL_STATUS, (): Promise<ExternalEndpointStatus> => this.assistant.externalStatus());
        ipcMain.handle(IpcChannel.ASSISTANT_EXTERNAL_REGENERATE, (): Promise<ExternalEndpointStatus> => this.assistant.regenerateToken());
    }

    private registerProviders(): void {
        ipcMain.handle(IpcChannel.ASSISTANT_PROVIDER_STATUS, (): Promise<ProviderStatus[]> => this.assistant.providerStatuses());

        ipcMain.handle(IpcChannel.ASSISTANT_CLI_TERMINAL, async (_event, which: unknown, action: unknown): Promise<IpcResult<null>> => {
            if (typeof which !== 'string' || !isCliProvider(which) || (action !== 'signIn' && action !== 'update')) {
                return { ok: false, error: 'Unknown CLI or step.' };
            }
            return IpcCommon.attempt(async () => {
                await this.assistant.openCliTerminal(which, action);
                return null;
            });
        });

        ipcMain.handle(IpcChannel.ASSISTANT_WSL_DISTRIBUTIONS, (): Promise<string[]> => this.assistant.wslDistributions());

        ipcMain.handle(IpcChannel.ASSISTANT_LIST_MODELS, (): Promise<IpcResult<AssistantModelOption[]>> =>
            IpcCommon.attempt(() => this.assistant.listModels()),
        );
    }

    private registerChat(): void {
        ipcMain.handle(IpcChannel.ASSISTANT_SEND, async (event, text: unknown): Promise<AssistantTurnOutcome> => {
            if (typeof text !== 'string' || !text.trim()) return { stopReason: 'error', error: 'Type a message first.' };
            const sender = event.sender;
            return this.assistant.send(text.trim(), agentEvent => {
                if (!sender.isDestroyed()) sender.send(IpcChannel.ASSISTANT_EVENT, agentEvent);
            });
        });

        ipcMain.handle(IpcChannel.ASSISTANT_STOP, () => this.assistant.stopTurn());
        ipcMain.handle(IpcChannel.ASSISTANT_RESET, () => this.assistant.reset());
    }

    /** API keys: only their status goes back; keys never leave this process. */
    private registerKeys(): void {
        ipcMain.handle(IpcChannel.ASSISTANT_KEY_STATUS, (): Promise<KeysOverview> => this.assistant.keysOverview());

        ipcMain.handle(IpcChannel.ASSISTANT_SAVE_KEY, async (_event, provider: unknown, key: unknown, allowInsecure: unknown): Promise<SaveKeyResult> => {
            if (!AssistantService.isKeyedProvider(provider)) return { ok: false, error: 'Unknown provider.' };
            if (typeof key !== 'string') return { ok: false, error: 'The key is empty.' };
            return this.assistant.saveKey(provider, key, allowInsecure === true);
        });

        ipcMain.handle(IpcChannel.ASSISTANT_REMOVE_KEY, async (_event, provider: unknown): Promise<KeyStatus | null> =>
            AssistantService.isKeyedProvider(provider) ? this.assistant.removeKey(provider) : null,
        );
    }
    //#endregion

    //#region constructor
    constructor(assistant: AssistantService, origins: KnownOrigins, bridge: WindowStateBridge) {
        this.assistant = assistant;
        this.origins = origins;
        this.bridge = bridge;
    }
    //#endregion

    //#region public
    public register(): void {
        this.bridge.listen();
        this.registerSettings();
        this.registerExternal();
        this.registerProviders();
        this.registerChat();
        this.registerKeys();
    }
    //#endregion
}
