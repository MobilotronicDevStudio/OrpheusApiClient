/**
 * One assistant conversation, held in the main process.
 *
 * Owns the message history, the connection to the MCP server, and the turn in
 * progress. The chat panel drives it over IPC and renders the events it emits.
 * Electron-free, so it can be tested directly.
 *
 * A turn runs one of two ways. With a chat provider, Orpheus's own agent loop
 * calls the model and runs its tools in process. With an agent backend (a
 * CLI), the backend runs the loop itself and reaches the tools through a
 * private MCP endpoint for this conversation.
 */
import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { runAgentTurn } from './agentLoop';
import { connectInProcess, IN_APP_CLIENT_NAME, type ToolSession } from './mcpSession';
import { AgentEndpoint } from './agents/agentEndpoint';
import type { AgentEvent, ChatMessage, ChatProvider } from '../../shared/assistant/llm/chatProvider';
import { isAgentBackend, type AgentBackend } from '../../shared/assistant/llm/agentBackend';
import type { AssistantTurnOutcome } from '../../shared/assistant/assistantSettings';
import { BodyStore } from '../../shared/assistant/responseShaper';
import { ASSISTANT_SYSTEM_PROMPT } from '../../shared/assistant/systemPrompt';
import { ErrorCommon } from '../../shared/common/errorCommon';

export interface ServerOptions {
    /** The conversation's body store, shared by every server it uses. */
    bodies: BodyStore;
    clientName?: string;
}

export interface ChatSessionDeps {
    createServer: (options: ServerOptions) => McpServer;
    /** The provider and model to use, read at the start of every turn. */
    provider: () => ChatProvider | AgentBackend | Promise<ChatProvider | AgentBackend>;
    model: () => string;
    emit: (event: AgentEvent) => void;
}

export class ChatSession {
    //#region private
    private messages: ChatMessage[] = [];
    private tools: ToolSession | null = null;
    private controller: AbortController | null = null;

    /** New per conversation, so a provider's prompt cache follows it. */
    private conversationId = randomUUID();

    /** Bodies the model can read back by handle, for this conversation only. */
    private bodies = new BodyStore();

    /** The provider or backend the conversation so far was held with. */
    private owner: { id: string; agent: boolean; place?: string } | undefined;
    /** The agent backend that holds this conversation, told when it ends. */
    private holder: AgentBackend | undefined;

    /** An agent backend's own id for this conversation, to continue it next turn. */
    private resumeId: string | undefined;

    private endpoint: AgentEndpoint | null = null;

    private async runChatTurn(provider: ChatProvider, model: string, text: string, signal: AbortSignal): Promise<AssistantTurnOutcome> {
        this.tools ??= await connectInProcess(this.deps.createServer({ bodies: this.bodies }));
        const result = await runAgentTurn(this.messages, text, {
            provider,
            conversationId: this.conversationId,
            model,
            system: ASSISTANT_SYSTEM_PROMPT,
            tools: this.tools,
            signal,
            onEvent: this.deps.emit,
        });
        this.messages = result.messages;
        return { stopReason: result.stopReason, error: result.error };
    }

    private async runBackendTurn(backend: AgentBackend, model: string, text: string, signal: AbortSignal): Promise<AssistantTurnOutcome> {
        this.endpoint ??= new AgentEndpoint({
            createServer: () => this.deps.createServer({ bodies: this.bodies, clientName: IN_APP_CLIENT_NAME }),
        });
        const mcp = await this.endpoint.start();
        const history = [...this.messages];
        this.messages.push({ role: 'user', content: text });

        const result = await backend.runTurn({
            model,
            system: ASSISTANT_SYSTEM_PROMPT,
            userText: text,
            history,
            resumeId: this.resumeId,
            mcp,
            signal,
            onEvent: event => this.record(event),
        });
        this.resumeId = result.resumeId ?? this.resumeId;
        this.holder = backend;
        if (result.error) this.deps.emit({ type: 'error', message: result.error });
        return { stopReason: result.stopReason, error: result.error };
    }

    /** Keeps the backend's replies and tool results in the history, and passes the event on. */
    private record(event: AgentEvent): void {
        if (event.type === 'assistant-message') this.messages.push(event.message);
        if (event.type === 'tool-result') this.messages.push(event.result);
        this.deps.emit(event);
    }

    /**
     * Starts over when the conversation moves to or from an agent backend.
     * A CLI holds the conversation itself, where no other provider can continue it.
     */
    private async startOverIfMoved(provider: ChatProvider | AgentBackend): Promise<void> {
        const agent = isAgentBackend(provider);
        const place = isAgentBackend(provider) ? provider.place : undefined;
        const moved = this.owner !== undefined && (this.owner.id !== provider.id || this.owner.place !== place);
        if (moved && (agent || this.owner!.agent)) await this.forget();
        this.owner = { id: provider.id, agent, place };
    }

    private async forget(): Promise<void> {
        this.messages = [];
        this.conversationId = randomUUID();
        this.bodies = new BodyStore();
        this.owner = undefined;
        const holder = this.holder;
        const resumeId = this.resumeId;
        this.holder = undefined;
        this.resumeId = undefined;
        if (holder && resumeId) await holder.endConversation?.(resumeId).catch(() => {});
        const tools = this.tools;
        const endpoint = this.endpoint;
        this.tools = null;
        this.endpoint = null;
        await tools?.close().catch(() => {});
        await endpoint?.stop().catch(() => {});
    }
    //#endregion

    //#region constructor
    constructor(private readonly deps: ChatSessionDeps) {}
    //#endregion

    //#region public
    get busy(): boolean {
        return this.controller !== null;
    }

    get history(): readonly ChatMessage[] {
        return this.messages;
    }

    /**
     * Runs one turn. Never rejects: failures come back in the outcome and as an
     * `error` event, so the panel has one path for both.
     */
    async send(text: string): Promise<AssistantTurnOutcome> {
        if (this.busy) {
            return { stopReason: 'error', error: 'The assistant is still answering. Stop it or wait for it to finish.' };
        }
        const model = this.deps.model();
        if (!model) {
            const error = 'Choose a model in the assistant settings first.';
            this.deps.emit({ type: 'error', message: error });
            return { stopReason: 'error', error };
        }

        const controller = new AbortController();
        this.controller = controller;
        try {
            const provider = await this.deps.provider();
            await this.startOverIfMoved(provider);
            return isAgentBackend(provider)
                ? await this.runBackendTurn(provider, model, text, controller.signal)
                : await this.runChatTurn(provider, model, text, controller.signal);
        } catch (error) {
            const message = ErrorCommon.messageOf(error);
            this.deps.emit({ type: 'error', message });
            return { stopReason: 'error', error: message };
        } finally {
            if (this.controller === controller) this.controller = null;
        }
    }

    stop(): void {
        this.controller?.abort();
    }

    /** Forgets the conversation and closes its MCP connections. */
    async reset(): Promise<void> {
        this.stop();
        await this.forget();
    }
    //#endregion
}
