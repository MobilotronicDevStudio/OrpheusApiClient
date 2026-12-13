/**
 * Ollama, through the official `ollama` SDK.
 *
 * Talks to a local server, so there is no key and nothing leaves the machine:
 * the option for users whose data cannot go to a cloud provider.
 */
import { Ollama, type ChatResponse, type Message, type Tool } from 'ollama';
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
    type ToolDefinition,
} from '../../../shared/assistant/llm/chatProvider';
import { formatBytes } from '../../../shared/assistant/llm/modelCatalog';
import { ErrorCommon } from '../../../shared/common/errorCommon';
import { ProviderCommon } from './providerCommon';

export const DEFAULT_OLLAMA_HOST = 'http://127.0.0.1:11434';

/**
 * Context window requested for every chat.
 *
 * Ollama's own default is 4096 tokens, and it silently drops the start of
 * anything longer; a single inlined 16 KB response body is ~4K tokens, so
 * the default would quietly lose the conversation. Larger costs memory and
 * speed on small GPUs; the user can tune it.
 */
export const DEFAULT_OLLAMA_CONTEXT = 16_384;

/**
 * How long Ollama keeps the model loaded after a request. While loaded it
 * reuses its computed state for a repeated prompt prefix: Ollama's form of
 * prompt caching. Its default of 5 minutes means a pause to read an answer
 * forces the whole conversation to be re-read, slowly, on modest hardware.
 */
export const OLLAMA_KEEP_ALIVE = '30m';

/** The part of the SDK client the adapter uses, so tests can supply a fake. */
export type OllamaClient = Pick<Ollama, 'chat' | 'list' | 'show'>;

export interface OllamaProviderOptions {
    host?: string;
    contextSize?: number;
    /** Injected in tests; built from `host` otherwise. */
    client?: OllamaClient;
}

/**
 * Splits reasoning a model leaked into its reply (`…</think>answer`) back out.
 * With `think` enabled Ollama separates it already; this covers models that
 * ignore the flag.
 */
export function splitLeakedThinking(content: string): { content: string; thinking?: string } {
    const end = content.lastIndexOf('</think>');
    if (end === -1) return { content };
    const thinking = content.slice(0, end).replace(/^\s*<think>/, '').trim();
    return { content: content.slice(end + '</think>'.length).trim(), thinking: thinking || undefined };
}

type OllamaStream = AsyncIterable<ChatResponse> & { abort(): void };

interface StreamedTurn {
    content: string;
    thinking: string;
    toolCalls: ChatToolCall[];
    doneReason: string | undefined;
}

/**
 * Maps why the turn ended. Tool calls win over a length cut-off: Ollama
 * reports them as they arrive, so they are complete.
 */
function toStopReason(turn: StreamedTurn, request: ChatRequest): StopReason {
    if (request.signal?.aborted) return 'aborted';
    if (turn.toolCalls.length) return 'tool-use';
    return turn.doneReason === 'length' ? 'max-tokens' : 'end';
}

export class OllamaProvider implements ChatProvider {
    //#region private
    private readonly host: string;
    private readonly contextSize: number;
    private readonly client: OllamaClient;
    /**
     * Per-model facts from `show`: capabilities (models without `thinking`
     * reject `think: true`) and the model's native context length.
     */
    private readonly modelInfo = new Map<string, Promise<{ capabilities: string[]; contextLength?: number }>>();
    private nextCallId = 1;

    private async open(request: ChatRequest): Promise<OllamaStream> {
        const thinks = (await this.infoOf(request.model)).capabilities.includes('thinking');
        try {
            return await this.client.chat({
                model: request.model,
                messages: toOllamaMessages(request.system, request.messages),
                tools: request.tools.map(toOllamaTool),
                stream: true,
                // Ask for reasoning separately rather than off: `think: false`
                // still leaks it into the reply on some models.
                ...(thinks ? { think: true } : {}),
                options: { num_ctx: this.contextSize },
                keep_alive: OLLAMA_KEEP_ALIVE,
            });
        } catch (error) {
            throw this.describe(error, request.model);
        }
    }

    private async *relay(iterator: OllamaStream, request: ChatRequest): AsyncGenerator<ChatEvent, StreamedTurn> {
        const turn: StreamedTurn = { content: '', thinking: '', toolCalls: [], doneReason: undefined };
        const stopListening = ProviderCommon.onAbort(request.signal, () => iterator.abort());
        try {
            for await (const chunk of iterator) {
                if (chunk.message?.thinking) {
                    turn.thinking += chunk.message.thinking;
                    yield { type: 'thinking', delta: chunk.message.thinking };
                }
                if (chunk.message?.content) {
                    turn.content += chunk.message.content;
                    yield { type: 'text', delta: chunk.message.content };
                }
                for (const call of chunk.message?.tool_calls ?? []) {
                    const toolCall: ChatToolCall = {
                        // Ollama's calls carry no id; results are matched by position and name.
                        id: `ollama_call_${this.nextCallId++}`,
                        name: call.function.name,
                        arguments: call.function.arguments ?? {},
                    };
                    turn.toolCalls.push(toolCall);
                    yield { type: 'tool-call', call: toolCall };
                }
                if (chunk.done) {
                    turn.doneReason = chunk.done_reason;
                    yield { type: 'usage', inputTokens: chunk.prompt_eval_count, outputTokens: chunk.eval_count };
                }
            }
        } catch (error) {
            if (!request.signal?.aborted && !isAbortError(error)) throw this.describe(error, request.model);
        } finally {
            stopListening();
        }
        return turn;
    }

    private infoOf(model: string): Promise<{ capabilities: string[]; contextLength?: number }> {
        let cached = this.modelInfo.get(model);
        if (!cached) {
            cached = this.client.show({ model })
                .then(info => ({ capabilities: info.capabilities ?? [], contextLength: contextLengthOf(info.model_info) }))
                // An unknown model surfaces properly from chat(); here, assume nothing.
                .catch(() => ({ capabilities: [] as string[] }));
            this.modelInfo.set(model, cached);
        }
        return cached;
    }

    private describe(error: unknown, model?: string): ProviderError {
        const message = ErrorCommon.messageOf(error);
        const status = (error as { status_code?: number })?.status_code;

        if (status === 404 && model) {
            return new ProviderError(`The model "${model}" is not installed in Ollama. Install it with: ollama pull ${model}`);
        }
        if (/ECONNREFUSED|fetch failed|Failed to fetch|ENOTFOUND/i.test(message)) {
            return new ProviderError(`Ollama is not running at ${this.host}. Start Ollama, or check the address in the assistant settings.`, true);
        }
        if (/does not support tools/i.test(message)) {
            return new ProviderError(`The model "${model}" cannot use tools, so it cannot work with your collections. Choose a model marked as supporting tools.`);
        }
        return new ProviderError(`Ollama: ${message}`, status === undefined || status >= 500);
    }
    //#endregion

    //#region constructor
    constructor(options: OllamaProviderOptions = {}) {
        this.host = options.host ?? DEFAULT_OLLAMA_HOST;
        this.contextSize = options.contextSize ?? DEFAULT_OLLAMA_CONTEXT;
        this.client = options.client ?? new Ollama({ host: this.host });
    }
    //#endregion

    //#region public
    public readonly id = 'ollama';

    public async listModels(): Promise<ModelInfo[]> {
        let models: { name: string; size?: number; details?: { parameter_size?: string; quantization_level?: string } }[];
        try {
            models = (await this.client.list()).models;
        } catch (error) {
            throw this.describe(error);
        }

        return Promise.all(models.map(async ({ name, size, details }): Promise<ModelInfo> => {
            const info = await this.infoOf(name);
            const facts = [
                details?.parameter_size && `${details.parameter_size} parameters`,
                details?.quantization_level,
                size ? formatBytes(size) : undefined,
            ].filter(Boolean);
            return {
                id: name,
                supportsTools: info.capabilities.includes('tools'),
                supportsThinking: info.capabilities.includes('thinking'),
                // What Orpheus asks for, capped by what the model supports.
                contextWindow: info.contextLength ? Math.min(info.contextLength, this.contextSize) : this.contextSize,
                cost: 'local',
                ...(facts.length ? { details: facts.join(' · ') } : {}),
            };
        }));
    }

    public async *stream(request: ChatRequest): AsyncIterable<ChatEvent> {
        const iterator = await this.open(request);
        const turn = yield* this.relay(iterator, request);

        const split = splitLeakedThinking(turn.content);
        const thinking = turn.thinking || split.thinking;
        const message: AssistantMessage = {
            role: 'assistant',
            content: split.content,
            ...(thinking ? { thinking } : {}),
            ...(turn.toolCalls.length ? { toolCalls: turn.toolCalls } : {}),
        };
        yield { type: 'done', stopReason: toStopReason(turn, request), message };
    }
    //#endregion
}

/**
 * The native context length from `show`'s model info, stored under an
 * architecture-specific key such as `qwen3.context_length`. The SDK types
 * it as a Map; over the wire it is a plain object.
 */
function contextLengthOf(info: unknown): number | undefined {
    const entries = info instanceof Map ? [...info.entries()] : Object.entries((info ?? {}) as Record<string, unknown>);
    const found = entries.find(([key]) => String(key).endsWith('.context_length'));
    return typeof found?.[1] === 'number' ? found[1] : undefined;
}

function isAbortError(error: unknown): boolean {
    return error instanceof Error && (error.name === 'AbortError' || /abort/i.test(error.message));
}

function toOllamaTool(tool: ToolDefinition): Tool {
    return {
        type: 'function',
        function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema as Tool['function']['parameters'],
        },
    };
}

export function toOllamaMessages(system: string, messages: ChatMessage[]): Message[] {
    const result: Message[] = [{ role: 'system', content: system }];

    for (const message of messages) {
        switch (message.role) {
            case 'user':
                result.push({ role: 'user', content: message.content });
                break;
            case 'assistant':
                // Reasoning is not replayed: Ollama models neither need nor expect it.
                result.push({
                    role: 'assistant',
                    content: message.content,
                    ...(message.toolCalls?.length
                        ? { tool_calls: message.toolCalls.map(call => ({ function: { name: call.name, arguments: call.arguments } })) }
                        : {}),
                });
                break;
            case 'tool':
                result.push({ role: 'tool', content: message.content, tool_name: message.name });
                break;
        }
    }

    return result;
}
