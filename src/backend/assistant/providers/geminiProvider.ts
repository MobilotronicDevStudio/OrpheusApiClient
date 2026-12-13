/**
 * Google Gemini, through the official `@google/genai` SDK.
 *
 * Model turns are replayed with their parts exactly as received: Gemini's
 * thinking models attach thought signatures to function-call parts, and a
 * call sent back without its signature is rejected. The raw parts travel in
 * the neutral message's `providerData`.
 */
import { ApiError, GoogleGenAI, type Content, type GenerateContentResponse, type Part } from '@google/genai';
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
import { withGeminiPricing } from '../../../shared/assistant/llm/modelCatalog';
import { ErrorCommon } from '../../../shared/common/errorCommon';
import { ProviderCommon } from './providerCommon';

/** Models with thinking, whose reasoning can be streamed as thoughts (2.5 and later). */
const THINKING_MODELS = /^gemini-(2\.5|[3-9])/;

/**
 * Models that answer `generateContent` but are not text chat models: speech,
 * images, transcription, computer use, robotics. The listing reports
 * `generateContent` for them too, so they are excluded by name.
 */
const NOT_CHAT = /(tts|image|transcribe|computer-use|robotics|banana|live|audio|embedding|customtools)/;

/** Finish reasons that mean the response was blocked rather than finished. */
const BLOCKED = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);

/** The part of the SDK the adapter uses, so tests can supply a fake. */
export interface GeminiClient {
    models: {
        generateContentStream: GoogleGenAI['models']['generateContentStream'];
        list: GoogleGenAI['models']['list'];
    };
}

interface StreamedTurn {
    parts: Part[];
    finishReason: string | undefined;
    usage: GenerateContentResponse['usageMetadata'];
}

export class GeminiProvider implements ChatProvider {
    //#region private
    private readonly client: GeminiClient;
    private nextCallId = 1;

    /** Starts the turn, or returns null when the user stopped it first. */
    private async open(request: ChatRequest): Promise<AsyncGenerator<GenerateContentResponse> | null> {
        try {
            return await this.client.models.generateContentStream({
                model: request.model,
                contents: toGeminiContents(request.messages),
                config: {
                    systemInstruction: request.system,
                    tools: [{
                        functionDeclarations: request.tools.map(tool => ({
                            name: tool.name,
                            description: tool.description,
                            parametersJsonSchema: tool.inputSchema,
                        })),
                    }],
                    ...(THINKING_MODELS.test(request.model) ? { thinkingConfig: { includeThoughts: true } } : {}),
                    abortSignal: request.signal,
                },
            });
        } catch (error) {
            if (request.signal?.aborted) return null;
            throw describeError(error);
        }
    }

    /** Relays thoughts and text as they stream, keeping every part for replay. */
    private async *relay(stream: AsyncGenerator<GenerateContentResponse>, request: ChatRequest): AsyncGenerator<ChatEvent, StreamedTurn> {
        const turn: StreamedTurn = { parts: [], finishReason: undefined, usage: undefined };
        try {
            for await (const chunk of stream) {
                const candidate = chunk.candidates?.[0];
                for (const part of candidate?.content?.parts ?? []) {
                    turn.parts.push(part);
                    if (part.text && part.thought) yield { type: 'thinking', delta: part.text };
                    else if (part.text) yield { type: 'text', delta: part.text };
                }
                if (candidate?.finishReason) turn.finishReason = candidate.finishReason;
                if (chunk.usageMetadata) turn.usage = chunk.usageMetadata;
            }
        } catch (error) {
            if (!request.signal?.aborted) throw describeError(error);
        }
        return turn;
    }

    /** The turn's function calls. Calls without an id get one, written into the part so the response can echo it. */
    private toolCallsOf(parts: Part[]): ChatToolCall[] {
        const toolCalls: ChatToolCall[] = [];
        for (const part of parts) {
            if (!part.functionCall?.name) continue;
            part.functionCall.id ??= `gemini_call_${this.nextCallId++}`;
            toolCalls.push({ id: part.functionCall.id, name: part.functionCall.name, arguments: part.functionCall.args ?? {} });
        }
        return toolCalls;
    }
    //#endregion

    //#region constructor
    constructor(options: { apiKey?: string; client?: GeminiClient }) {
        ProviderCommon.requireKey(options, 'Add your Gemini API key in the assistant settings to use Gemini. A free key is available from Google AI Studio.');
        this.client = options.client ?? new GoogleGenAI({ apiKey: options.apiKey });
    }
    //#endregion

    //#region public
    public readonly id = 'gemini';

    public async listModels(): Promise<ModelInfo[]> {
        try {
            const models: ModelInfo[] = [];
            for await (const model of await this.client.models.list()) {
                const id = (model.name ?? '').replace(/^models\//, '');
                if (id.startsWith('gemini-') && !NOT_CHAT.test(id) && (model.supportedActions ?? []).includes('generateContent')) {
                    models.push(withGeminiPricing({
                        id,
                        supportsTools: true,
                        supportsThinking: model.thinking ?? THINKING_MODELS.test(id),
                        displayName: model.displayName,
                        contextWindow: model.inputTokenLimit,
                        maxOutputTokens: model.outputTokenLimit,
                    }));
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
            yield ProviderCommon.abortedTurn(textOf(turn.parts));
            return;
        }

        if (turn.usage) yield usageOf(turn.usage);
        const toolCalls = this.toolCallsOf(turn.parts);
        for (const call of toolCalls) yield { type: 'tool-call', call };

        const thinking = turn.parts.filter(p => p.thought && p.text).map(p => p.text).join('').trim();
        const message: AssistantMessage = {
            role: 'assistant',
            content: textOf(turn.parts),
            ...(thinking ? { thinking } : {}),
            ...(toolCalls.length ? { toolCalls } : {}),
            providerData: { provider: 'gemini', data: turn.parts },
        };
        yield { type: 'done', stopReason: toStopReason(turn.finishReason, toolCalls), message };
    }
    //#endregion
}

/** What the turn cost. Gemini caches repeated prefixes implicitly; cachedInputTokens reports the hits. */
function usageOf(usage: NonNullable<GenerateContentResponse['usageMetadata']>): ChatEvent {
    return {
        type: 'usage',
        inputTokens: usage.promptTokenCount,
        outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
        cachedInputTokens: usage.cachedContentTokenCount ?? 0,
    };
}

/** Maps the finish reason. A length cut-off or a block wins over the calls made before it. */
function toStopReason(finishReason: string | undefined, toolCalls: ChatToolCall[]): StopReason {
    if (finishReason === 'MAX_TOKENS') return 'max-tokens';
    if (finishReason && BLOCKED.has(finishReason)) return 'refusal';
    return toolCalls.length ? 'tool-use' : 'end';
}

function textOf(parts: Part[]): string {
    return parts.filter(p => p.text && !p.thought).map(p => p.text).join('');
}

/**
 * Maps the neutral conversation to Gemini contents.
 *
 * Model turns this adapter produced are replayed with their original parts.
 * Consecutive tool results become one user turn of function responses, in
 * call order.
 */
export function toGeminiContents(messages: ChatMessage[]): Content[] {
    const result: Content[] = [];
    let responses: Part[] = [];

    const flush = () => {
        if (responses.length) result.push({ role: 'user', parts: responses });
        responses = [];
    };

    for (const message of messages) {
        if (message.role === 'tool') {
            responses.push({
                functionResponse: {
                    // Synthesized ids were never seen by Gemini; only real ones are echoed.
                    ...(message.toolCallId.startsWith('gemini_call_') ? {} : { id: message.toolCallId }),
                    name: message.name,
                    response: message.isError ? { error: message.content } : { output: message.content },
                },
            });
            continue;
        }
        flush();

        if (message.role === 'user') {
            result.push({ role: 'user', parts: [{ text: message.content }] });
            continue;
        }

        if (message.providerData?.provider === 'gemini') {
            const parts = (message.providerData.data as Part[]).map(part =>
                part.functionCall?.id?.startsWith('gemini_call_')
                    ? { ...part, functionCall: { name: part.functionCall.name, args: part.functionCall.args } }
                    : part);
            result.push({ role: 'model', parts });
            continue;
        }

        // From another provider: rebuild without reasoning, which is not Gemini's to replay.
        const parts: Part[] = [];
        if (message.content) parts.push({ text: message.content });
        for (const call of message.toolCalls ?? []) parts.push({ functionCall: { name: call.name, args: call.arguments } });
        if (parts.length) result.push({ role: 'model', parts });
    }

    flush();
    return result;
}

/**
 * Google's own explanation, from the JSON error body the SDK puts in the
 * message (sometimes after a "got status: …" prefix).
 */
export function googleReason(error: ApiError): string {
    // The body's message can itself be Google's JSON error text, so unwrap
    // until a plain sentence remains.
    let text = error.message;
    for (let depth = 0; depth < 4; depth++) {
        const start = text.search(/[[{]/);
        if (start === -1) break;
        let body: unknown;
        try {
            body = JSON.parse(text.slice(start));
        } catch {
            break;
        }
        const first = Array.isArray(body) ? body[0] : body;
        const record = first as { error?: { message?: unknown }; message?: unknown } | undefined;
        const detail = record?.error?.message ?? record?.message;
        if (typeof detail !== 'string' || !detail.trim()) break;
        text = detail.trim();
    }
    return text.slice(0, 400);
}

/**
 * Turns SDK and network errors into messages a user can act on, always with
 * Google's reason attached; the same status code covers several causes
 * (429 is both "slow down" and "this model has no free quota").
 */
export function describeError(error: unknown): ProviderError {
    if (error instanceof ApiError) {
        const reason = googleReason(error);
        const because = ` (Google: ${reason})`;

        if (/api[_ ]key[_ ]invalid|api key not valid/i.test(reason)) {
            return new ProviderError(`Google rejected the Gemini API key. Check it in the assistant settings.${because}`);
        }
        if (/location is not supported/i.test(reason)) {
            return new ProviderError(`Google does not offer this Gemini API plan in your location.${because}`);
        }
        if (error.status === 429 && /limit:\s*0\b/.test(reason)) {
            return new ProviderError(`This model has no free-tier quota on your key. Choose a Flash or Flash-Lite model, or enable billing in Google AI Studio.${because}`);
        }
        if (error.status === 429) {
            return new ProviderError(`Gemini's rate limit or daily quota was reached. Wait a minute and try again.${because}`, true);
        }
        if (error.status === 401 || error.status === 403) {
            return new ProviderError(`Google refused this request for your key.${because}`);
        }
        if (error.status === 404) {
            return new ProviderError(`Gemini cannot use that model for chat. Choose another in the model list.${because}`);
        }
        return new ProviderError(`Gemini: ${reason}`, error.status >= 500);
    }
    const message = ErrorCommon.messageOf(error);
    if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(message)) {
        return new ProviderError('Could not reach Google. Check your internet connection.', true);
    }
    return error instanceof ProviderError ? error : new ProviderError(`Gemini: ${message}`);
}
