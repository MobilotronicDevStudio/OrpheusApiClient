/**
 * The provider-neutral contract between the agent loop and a model provider.
 *
 * Each provider adapter (Anthropic, OpenAI, Ollama, each on its own official
 * SDK) translates between these shapes and its API. Nothing outside an
 * adapter ever sees a provider-specific type.
 */

export interface ChatToolCall {
    /** Unique within the conversation; adapters synthesize one when the API has none. */
    id: string;
    name: string;
    arguments: Record<string, unknown>;
}

export interface UserMessage {
    role: 'user';
    content: string;
}

export interface AssistantMessage {
    role: 'assistant';
    /** Visible reply text. May be empty when the turn only calls tools. */
    content: string;
    /** Reasoning, when the model exposes it. Shown collapsed; never sent back as a reply. */
    thinking?: string;
    toolCalls?: ChatToolCall[];
    /**
     * The provider's own representation of this message, for adapters that
     * must replay it verbatim (Anthropic's signed thinking blocks). Opaque to
     * everything but the adapter that produced it, and dropped when the
     * conversation moves to a different provider.
     */
    providerData?: { provider: string; data: unknown };
}

export interface ToolResultMessage {
    role: 'tool';
    toolCallId: string;
    name: string;
    /** Already sanitized by the MCP server. */
    content: string;
    isError?: boolean;
}

export type ChatMessage = UserMessage | AssistantMessage | ToolResultMessage;

export interface ToolDefinition {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
}

export type StopReason =
    | 'end'          // the model finished its reply
    | 'tool-use'     // the model wants tool results before continuing
    | 'max-tokens'   // the output limit cut the reply short
    | 'refusal'      // the provider declined the request
    | 'aborted';     // the user stopped it

export type ChatEvent =
    | { type: 'text'; delta: string }
    | { type: 'thinking'; delta: string }
    | { type: 'tool-call'; call: ChatToolCall }
    | {
        type: 'usage';
        /** All input tokens, cached or not. */
        inputTokens?: number;
        outputTokens?: number;
        /** Part of `inputTokens` served from the provider's prompt cache (billed far lower). */
        cachedInputTokens?: number;
        /** Part of `inputTokens` written to the cache this time (Anthropic bills a premium). */
        cacheWriteTokens?: number;
    }
    | { type: 'done'; stopReason: StopReason; message: AssistantMessage };

/** Why an agent turn (possibly several model calls) ended. */
export type AgentStopReason = StopReason | 'max-rounds' | 'error';

/** What the agent loop reports while a turn runs; the chat panel renders these. */
export type AgentEvent =
    | Exclude<ChatEvent, { type: 'done' }>
    | { type: 'assistant-message'; message: AssistantMessage }
    | { type: 'tool-result'; result: ToolResultMessage }
    | { type: 'error'; message: string };

export interface ChatRequest {
    /**
     * Stable for one conversation. Providers that route by a cache key
     * (OpenAI's `prompt_cache_key`) use it so every round lands on the same cache.
     */
    conversationId?: string;
    model: string;
    system: string;
    messages: ChatMessage[];
    tools: ToolDefinition[];
    signal?: AbortSignal;
}

/** `subscription`: covered by the user's own plan with a CLI's vendor, within its usage limits. */
export type CostTier = 'local' | 'free' | 'low' | 'medium' | 'high' | 'paid' | 'subscription';

export interface ModelInfo {
    id: string;
    supportsTools: boolean;
    supportsThinking?: boolean;
    displayName?: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    /** Cost class, only where it comes from the provider's published pricing. */
    cost?: CostTier;
    /** List price in USD per million tokens, where published. */
    price?: { input: number; output: number };
    /** Extra facts worth showing, e.g. "4.0B parameters · Q4_K_M · 2.5 GB". */
    details?: string;
    /** Listed after the main models, as the vendor's own picker tucks it away (older models). */
    secondary?: boolean;
    /** The vendor's own default, which a new chat starts on. */
    recommended?: boolean;
}

export interface ChatProvider {
    readonly id: string;
    listModels(): Promise<ModelInfo[]>;
    /**
     * Generates one assistant turn. Ends with exactly one `done` event, unless
     * it throws. Must honour `signal` promptly.
     */
    stream(request: ChatRequest): AsyncIterable<ChatEvent>;
}

/**
 * An error a provider raises with a message fit to show the user as is
 * ("Ollama is not running", "invalid API key") rather than a stack trace.
 */
export class ProviderError extends Error {
    constructor(message: string, readonly retryable = false) {
        super(message);
        this.name = 'ProviderError';
    }
}
