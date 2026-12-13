/**
 * Anthropic, through the official `@anthropic-ai/sdk`.
 *
 * A streaming manual loop turn: `messages.stream()` for live text and
 * reasoning, `finalMessage()` for the authoritative result. Assistant content
 * is replayed to the API exactly as it came back (thinking blocks carry
 * signatures that only stay valid unmodified), so it travels in the neutral
 * message's `providerData`.
 */
import Anthropic from '@anthropic-ai/sdk';
import type {
    BetaContentBlock,
    BetaContentBlockParam,
    BetaMessage,
    BetaMessageParam,
    BetaToolResultBlockParam,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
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
import { withAnthropicPricing } from '../../../shared/assistant/llm/modelCatalog';
import { ProviderCommon } from './providerCommon';

/** Output ceiling per turn. Streaming keeps a large one clear of HTTP timeouts. */
const MAX_TOKENS = 64_000;

/** Models that take adaptive thinking and an effort level (Claude 4.6 and later). */
const ADAPTIVE_MODELS = /^claude-(opus|sonnet|fable|mythos)-(4-[6-9]|5)/;

/**
 * Models that accept server-side refusal fallbacks in their `"default"` form:
 * a request one model declines for policy reasons is answered by another,
 * inside the same call, instead of simply stopping.
 */
const FALLBACK_MODELS = /^claude-(fable-5-1|opus-5-5|opus-5|sonnet-5-5)$/;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** The part of the SDK the adapter uses, so tests can supply a fake. */
export interface AnthropicClient {
    beta: { messages: { stream: Anthropic['beta']['messages']['stream'] } };
    models: { list: Anthropic['models']['list'] };
}

type AnthropicStream = ReturnType<AnthropicClient['beta']['messages']['stream']>;

export class AnthropicProvider implements ChatProvider {
    //#region private
    private readonly client: AnthropicClient;

    private open(request: ChatRequest): AnthropicStream {
        const adaptive = ADAPTIVE_MODELS.test(request.model);
        const fallbacks = FALLBACK_MODELS.test(request.model);

        return this.client.beta.messages.stream({
            model: request.model,
            max_tokens: MAX_TOKENS,
            // Prompt caching, the pattern recommended for agent loops: an explicit
            // breakpoint closing the static prefix (tools render first, then this
            // system block), plus automatic caching below, which moves a second
            // breakpoint to the end of the conversation each round, so every
            // round reads all earlier rounds from cache. Both use the default
            // 5-minute lifetime; each read refreshes it, and rounds are seconds apart.
            system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
            cache_control: { type: 'ephemeral' },
            tools: request.tools.map(tool => ({
                name: tool.name,
                description: tool.description,
                input_schema: tool.inputSchema as { type: 'object' },
            })),
            messages: toAnthropicMessages(request.messages),
            ...(adaptive
                ? {
                    // "summarized" so the panel can show reasoning; it is
                    // billed the same as the default, which hides it.
                    thinking: { type: 'adaptive', display: 'summarized' },
                    output_config: { effort: 'medium' },
                }
                : {}),
            ...(fallbacks ? { betas: [FALLBACK_BETA], fallbacks: 'default' } : {}),
        });
    }

    private async *relay(stream: AnthropicStream, request: ChatRequest): AsyncGenerator<ChatEvent, BetaMessage | null> {
        const stopListening = ProviderCommon.onAbort(request.signal, () => stream.abort());
        try {
            for await (const event of stream) {
                if (event.type !== 'content_block_delta') continue;
                if (event.delta.type === 'text_delta') yield { type: 'text', delta: event.delta.text };
                else if (event.delta.type === 'thinking_delta') yield { type: 'thinking', delta: event.delta.thinking };
            }
            return await stream.finalMessage();
        } catch (error) {
            if (request.signal?.aborted || error instanceof Anthropic.APIUserAbortError) return null;
            throw describeError(error);
        } finally {
            stopListening();
        }
    }
    //#endregion

    //#region constructor
    constructor(options: { apiKey?: string; client?: AnthropicClient }) {
        ProviderCommon.requireKey(options, 'Add your Anthropic API key in the assistant settings to use Claude.');
        this.client = options.client ?? new Anthropic({ apiKey: options.apiKey });
    }
    //#endregion

    //#region public
    public readonly id = 'anthropic';

    public async listModels(): Promise<ModelInfo[]> {
        try {
            const models: ModelInfo[] = [];
            for await (const model of this.client.models.list()) {
                models.push(withAnthropicPricing({
                    id: model.id,
                    supportsTools: true,
                    supportsThinking: ADAPTIVE_MODELS.test(model.id),
                    displayName: model.display_name,
                    contextWindow: model.max_input_tokens ?? undefined,
                    maxOutputTokens: model.max_tokens ?? undefined,
                }));
            }
            return models;
        } catch (error) {
            throw describeError(error);
        }
    }

    public async *stream(request: ChatRequest): AsyncIterable<ChatEvent> {
        const final = yield* this.relay(this.open(request), request);
        if (!final) {
            yield ProviderCommon.abortedTurn();
            return;
        }

        yield usageOf(final);
        const message = toAssistantMessage(final.content);
        for (const call of message.toolCalls ?? []) yield { type: 'tool-call', call };
        yield { type: 'done', stopReason: toStopReason(final.stop_reason, message), message };
    }
    //#endregion
}

/** What the turn cost. Input includes cache reads and writes, which are also reported apart. */
function usageOf(final: BetaMessage): ChatEvent {
    const cacheRead = final.usage.cache_read_input_tokens ?? 0;
    const cacheWrite = final.usage.cache_creation_input_tokens ?? 0;
    return {
        type: 'usage',
        inputTokens: final.usage.input_tokens + cacheRead + cacheWrite,
        outputTokens: final.usage.output_tokens,
        cachedInputTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
    };
}

/** Maps the API's stop reason; a refusal never runs the turn's tools. */
function toStopReason(reason: BetaMessage['stop_reason'], message: AssistantMessage): StopReason {
    switch (reason) {
        case 'tool_use': return message.toolCalls?.length ? 'tool-use' : 'end';
        case 'max_tokens':
        case 'model_context_window_exceeded': return 'max-tokens';
        case 'refusal': return 'refusal';
        default: return 'end';
    }
}

/** Builds the neutral message, keeping the raw blocks for verbatim replay. */
function toAssistantMessage(content: BetaContentBlock[]): AssistantMessage {
    const text = content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('');
    const thinking = content.filter(b => b.type === 'thinking').map(b => (b as { thinking: string }).thinking).join('\n').trim();
    const toolCalls: ChatToolCall[] = content
        .filter(b => b.type === 'tool_use')
        .map(b => {
            const block = b as { id: string; name: string; input: unknown };
            return {
                id: block.id,
                name: block.name,
                arguments: block.input && typeof block.input === 'object' ? block.input as Record<string, unknown> : {},
            };
        });

    return {
        role: 'assistant',
        content: text,
        ...(thinking ? { thinking } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
        providerData: { provider: 'anthropic', data: content },
    };
}

/**
 * Maps the neutral conversation to the API's.
 *
 * Assistant turns this adapter produced are replayed unchanged. Consecutive
 * tool results go back in a single user message; splitting them teaches the
 * model to stop calling tools in parallel.
 */
export function toAnthropicMessages(messages: ChatMessage[]): BetaMessageParam[] {
    const result: BetaMessageParam[] = [];
    let pendingResults: BetaToolResultBlockParam[] = [];

    const flushResults = () => {
        if (pendingResults.length) result.push({ role: 'user', content: pendingResults });
        pendingResults = [];
    };

    for (const message of messages) {
        if (message.role === 'tool') {
            pendingResults.push({
                type: 'tool_result',
                tool_use_id: message.toolCallId,
                content: message.content,
                ...(message.isError ? { is_error: true } : {}),
            });
            continue;
        }
        flushResults();

        if (message.role === 'user') {
            result.push({ role: 'user', content: message.content });
            continue;
        }

        if (message.providerData?.provider === 'anthropic') {
            result.push({ role: 'assistant', content: message.providerData.data as BetaContentBlockParam[] });
            continue;
        }

        // Produced by another provider: rebuild from the neutral form. Its
        // reasoning is not replayed; another model's thinking is not ours to sign.
        const content: BetaContentBlockParam[] = [];
        if (message.content) content.push({ type: 'text', text: message.content });
        for (const call of message.toolCalls ?? []) {
            content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments });
        }
        if (content.length) result.push({ role: 'assistant', content });
    }

    flushResults();
    return result;
}

function describeError(error: unknown): ProviderError {
    return ProviderCommon.describeSdkError(Anthropic, 'Anthropic', 'Anthropic\'s rate limit was reached. Wait a moment and try again.', error);
}
