/**
 * OpenAI, through the official `openai` SDK.
 *
 * Uses Chat Completions with streamed tool calls: the conversation is resent
 * whole each turn, which maps one-to-one onto the neutral message list the
 * agent loop keeps. Tool-call arguments arrive as JSON fragments keyed by
 * index and are assembled before the turn ends.
 */
import OpenAI from 'openai';
import type {
    ChatCompletionChunk,
    ChatCompletionMessageParam,
    ChatCompletionTool,
} from 'openai/resources/chat/completions';
import {
    ProviderError,
    type AssistantMessage,
    type ChatEvent,
    type ChatMessage,
    type ChatProvider,
    type ChatRequest,
    type ChatToolCall,
    type ModelInfo,
    type StopReason,
} from '../../../shared/assistant/llm/chatProvider';
import { ProviderCommon } from './providerCommon';

/**
 * Model ids that are chat models, as opposed to embeddings, audio, image or
 * moderation models that `models.list()` also returns.
 */
const CHAT_MODEL = /^(gpt-|o\d|chatgpt-)/;
const NOT_CHAT = /(embedding|tts|whisper|transcribe|audio|realtime|image|dall-e|moderation|search)/;

/** The part of the SDK the adapter uses, so tests can supply a fake. */
export interface OpenAIClient {
    chat: { completions: { create: OpenAI['chat']['completions']['create'] } };
    models: { list: OpenAI['models']['list'] };
}

interface StreamedTurn {
    content: string;
    finishReason: string | null;
    /** Arguments stream as JSON fragments, keyed by the call's index. */
    calls: Map<number, { id: string; name: string; args: string }>;
}

export class OpenAIProvider implements ChatProvider {
    //#region private
    private readonly client: OpenAIClient;

    /** Starts the turn, or returns null when the user stopped it first. */
    private async open(request: ChatRequest): Promise<AsyncIterable<ChatCompletionChunk> | null> {
        try {
            return await this.client.chat.completions.create({
                model: request.model,
                messages: toOpenAIMessages(request.system, request.messages),
                tools: request.tools.map((tool): ChatCompletionTool => ({
                    type: 'function',
                    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
                })),
                stream: true,
                stream_options: { include_usage: true },
                // OpenAI caches prompt prefixes automatically; a per-conversation
                // key routes every round of a conversation to the same cache.
                ...(request.conversationId ? { prompt_cache_key: `orpheus-${request.conversationId}` } : {}),
            }, { signal: request.signal });
        } catch (error) {
            if (request.signal?.aborted || error instanceof OpenAI.APIUserAbortError) return null;
            throw describeError(error);
        }
    }

    private async *relay(stream: AsyncIterable<ChatCompletionChunk>, request: ChatRequest): AsyncGenerator<ChatEvent, StreamedTurn> {
        const turn: StreamedTurn = { content: '', finishReason: null, calls: new Map() };
        try {
            for await (const chunk of stream) {
                if (chunk.usage) {
                    yield {
                        type: 'usage',
                        inputTokens: chunk.usage.prompt_tokens,
                        outputTokens: chunk.usage.completion_tokens,
                        cachedInputTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
                    };
                }
                const choice = chunk.choices[0];
                if (!choice) continue;
                if (choice.delta?.content) {
                    turn.content += choice.delta.content;
                    yield { type: 'text', delta: choice.delta.content };
                }
                for (const part of choice.delta?.tool_calls ?? []) {
                    const call = turn.calls.get(part.index) ?? { id: '', name: '', args: '' };
                    if (part.id) call.id = part.id;
                    if (part.function?.name) call.name += part.function.name;
                    if (part.function?.arguments) call.args += part.function.arguments;
                    turn.calls.set(part.index, call);
                }
                if (choice.finish_reason) turn.finishReason = choice.finish_reason;
            }
        } catch (error) {
            if (!request.signal?.aborted && !(error instanceof OpenAI.APIUserAbortError)) throw describeError(error);
        }
        return turn;
    }
    //#endregion

    //#region constructor
    constructor(options: { apiKey?: string; client?: OpenAIClient }) {
        ProviderCommon.requireKey(options, 'Add your OpenAI API key in the assistant settings to use OpenAI models.');
        this.client = options.client ?? new OpenAI({ apiKey: options.apiKey });
    }
    //#endregion

    //#region public
    public readonly id = 'openai';

    public async listModels(): Promise<ModelInfo[]> {
        try {
            const models: ModelInfo[] = [];
            for await (const model of this.client.models.list()) {
                if (CHAT_MODEL.test(model.id) && !NOT_CHAT.test(model.id)) {
                    models.push({ id: model.id, supportsTools: true });
                }
            }
            return models.sort((a, b) => a.id.localeCompare(b.id));
        } catch (error) {
            throw describeError(error);
        }
    }

    public async *stream(request: ChatRequest): AsyncIterable<ChatEvent> {
        const stream = await this.open(request);
        if (!stream) {
            yield ProviderCommon.abortedTurn();
            return;
        }

        const turn = yield* this.relay(stream, request);
        if (request.signal?.aborted) {
            yield ProviderCommon.abortedTurn(turn.content);
            return;
        }

        const toolCalls = assembleToolCalls(turn.calls);
        for (const call of toolCalls) yield { type: 'tool-call', call };
        const message: AssistantMessage = { role: 'assistant', content: turn.content, ...(toolCalls.length ? { toolCalls } : {}) };
        yield { type: 'done', stopReason: toStopReason(turn.finishReason, toolCalls), message };
    }
    //#endregion
}

function assembleToolCalls(calls: StreamedTurn['calls']): ChatToolCall[] {
    return [...calls.entries()]
        .sort(([a], [b]) => a - b)
        .map(([index, call]) => ({ id: call.id || `openai_call_${index}`, name: call.name, arguments: parseArguments(call.args) }));
}

/** Maps the finish reason. A length cut-off or a filter wins over the tool calls made before it. */
function toStopReason(finishReason: string | null, toolCalls: ChatToolCall[]): StopReason {
    if (finishReason === 'length') return 'max-tokens';
    if (finishReason === 'content_filter') return 'refusal';
    return toolCalls.length ? 'tool-use' : 'end';
}

/**
 * Parses streamed arguments. Malformed JSON becomes an empty object: the MCP
 * server then rejects the call with a validation error the model can correct,
 * which beats failing the whole turn.
 */
function parseArguments(text: string): Record<string, unknown> {
    if (!text.trim()) return {};
    try {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

export function toOpenAIMessages(system: string, messages: ChatMessage[]): ChatCompletionMessageParam[] {
    const result: ChatCompletionMessageParam[] = [{ role: 'system', content: system }];

    for (const message of messages) {
        switch (message.role) {
            case 'user':
                result.push({ role: 'user', content: message.content });
                break;
            case 'assistant':
                result.push({
                    role: 'assistant',
                    content: message.content || null,
                    ...(message.toolCalls?.length
                        ? {
                            tool_calls: message.toolCalls.map(call => ({
                                id: call.id,
                                type: 'function' as const,
                                function: { name: call.name, arguments: JSON.stringify(call.arguments) },
                            })),
                        }
                        : {}),
                });
                break;
            case 'tool':
                result.push({ role: 'tool', tool_call_id: message.toolCallId, content: message.content });
                break;
        }
    }

    return result;
}

function describeError(error: unknown): ProviderError {
    return ProviderCommon.describeSdkError(OpenAI, 'OpenAI', 'OpenAI\'s rate limit or quota was reached. Check your plan, or wait and try again.', error);
}
