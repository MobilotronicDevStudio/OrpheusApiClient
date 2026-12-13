/**
 * Turns Claude Code's `--output-format stream-json` events into the agent
 * events the chat panel renders.
 *
 * Anthropic doesn't promise the format won't change, so the reader takes only
 * the fields it needs, ignores event types and fields it doesn't know, and
 * treats a missing field as an older CLI rather than an error.
 *
 * One model reply can arrive as several `assistant` events, one per content
 * block, after its streamed deltas. The reply is complete when the next one
 * starts, its tool results arrive, or the turn ends.
 */
import type { AgentEvent, AssistantMessage, ChatToolCall } from '../../../shared/assistant/llm/chatProvider';

/** The prefix Claude Code gives the tools of the MCP server we register as `orpheus`. */
export const ORPHEUS_TOOL_PREFIX = 'mcp__orpheus__';

export type ClaudeOutcome =
    | { kind: 'success' }
    | { kind: 'error'; message: string }
    | { kind: 'max-turns' };

interface PendingReply {
    id?: string;
    text: string;
    thinking: string;
    toolCalls: ChatToolCall[];
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function str(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

/** Text of a tool result, given as a string or as content blocks. */
function resultText(content: unknown): string {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.filter(isObject).filter(block => block.type === 'text').map(block => str(block.text)).join('\n');
}

export class ClaudeStreamReader {
    //#region private
    private reply: PendingReply | null = null;
    private readonly toolNames = new Map<string, string>();
    private sessionIdValue: string | undefined;
    private outcomeValue: ClaudeOutcome | undefined;

    private readonly emit: (event: AgentEvent) => void;

    private pendingReply(id?: string): PendingReply {
        if (this.reply && id && this.reply.id && this.reply.id !== id) this.finishReply();
        this.reply ??= { id, text: '', thinking: '', toolCalls: [] };
        this.reply.id ??= id;
        return this.reply;
    }

    private finishReply(): void {
        const reply = this.reply;
        this.reply = null;
        if (!reply) return;
        const message: AssistantMessage = { role: 'assistant', content: reply.text };
        if (reply.thinking) message.thinking = reply.thinking;
        if (reply.toolCalls.length) message.toolCalls = reply.toolCalls;
        this.emit({ type: 'assistant-message', message });
    }

    private readStreamEvent(event: Json): void {
        if (event.type === 'message_start') {
            this.finishReply();
            this.pendingReply(isObject(event.message) ? str(event.message.id) || undefined : undefined);
            return;
        }
        if (event.type !== 'content_block_delta' || !isObject(event.delta)) return;
        const delta = event.delta;
        if (delta.type === 'text_delta' && str(delta.text)) {
            this.emit({ type: 'text', delta: str(delta.text) });
        } else if (delta.type === 'thinking_delta' && str(delta.thinking)) {
            this.emit({ type: 'thinking', delta: str(delta.thinking) });
        }
    }

    private readAssistant(message: Json): void {
        const reply = this.pendingReply(str(message.id) || undefined);
        const blocks = Array.isArray(message.content) ? message.content.filter(isObject) : [];
        for (const block of blocks) {
            if (block.type === 'text') {
                reply.text += str(block.text);
            } else if (block.type === 'thinking') {
                reply.thinking += str(block.thinking);
            } else if (block.type === 'tool_use') {
                const call: ChatToolCall = {
                    id: str(block.id),
                    name: ClaudeStreamReader.toolName(str(block.name)),
                    arguments: isObject(block.input) ? block.input : {},
                };
                this.toolNames.set(call.id, call.name);
                reply.toolCalls.push(call);
                this.emit({ type: 'tool-call', call });
            }
        }
    }

    private readToolResults(message: Json): void {
        const blocks = Array.isArray(message.content) ? message.content.filter(isObject) : [];
        const results = blocks.filter(block => block.type === 'tool_result');
        if (!results.length) return;
        this.finishReply();
        for (const block of results) {
            const toolCallId = str(block.tool_use_id);
            this.emit({
                type: 'tool-result',
                result: {
                    role: 'tool',
                    toolCallId,
                    name: this.toolNames.get(toolCallId) ?? '',
                    content: resultText(block.content),
                    isError: block.is_error === true,
                },
            });
        }
    }

    private readResult(event: Json): void {
        this.finishReply();
        if (isObject(event.usage)) {
            const usage = event.usage;
            const num = (value: unknown) => (typeof value === 'number' ? value : 0);
            const cached = num(usage.cache_read_input_tokens);
            const written = num(usage.cache_creation_input_tokens);
            this.emit({
                type: 'usage',
                inputTokens: num(usage.input_tokens) + cached + written,
                outputTokens: num(usage.output_tokens),
                cachedInputTokens: cached,
                cacheWriteTokens: written,
            });
        }
        if (event.subtype === 'error_max_turns') {
            this.outcomeValue = { kind: 'max-turns' };
        } else if (event.is_error === true) {
            // `subtype` can say "success" on a failed turn; `is_error` is the one to trust.
            const errors = Array.isArray(event.errors) ? event.errors.map(str).filter(Boolean) : [];
            this.outcomeValue = { kind: 'error', message: str(event.result) || errors.join(' ') || 'Claude Code reported an error.' };
        } else {
            this.outcomeValue = { kind: 'success' };
        }
    }
    //#endregion

    //#region constructor
    constructor(emit: (event: AgentEvent) => void) {
        this.emit = emit;
    }
    //#endregion

    //#region public
    /** Claude Code's id for the conversation, once it has said. */
    public get sessionId(): string | undefined {
        return this.sessionIdValue;
    }

    /** How the turn ended; undefined when the stream stopped before its result. */
    public get outcome(): ClaudeOutcome | undefined {
        return this.outcomeValue;
    }

    /** Our own tools by their own names; any other tool keeps Claude Code's name. */
    public static toolName(name: string): string {
        return name.startsWith(ORPHEUS_TOOL_PREFIX) ? name.slice(ORPHEUS_TOOL_PREFIX.length) : name;
    }

    /** Reads one line of output. A line that isn't JSON is ignored. */
    public readLine(line: string): void {
        let event: unknown;
        try {
            event = JSON.parse(line);
        } catch {
            return;
        }
        if (!isObject(event)) return;
        if (typeof event.session_id === 'string' && event.session_id) this.sessionIdValue = event.session_id;
        // Messages from inside a subagent belong to its own tool call, not to the conversation.
        if (typeof event.parent_tool_use_id === 'string' && event.parent_tool_use_id) return;

        switch (event.type) {
            case 'stream_event':
                if (isObject(event.event)) this.readStreamEvent(event.event);
                break;
            case 'assistant':
                if (isObject(event.message)) this.readAssistant(event.message);
                break;
            case 'user':
                if (isObject(event.message)) this.readToolResults(event.message);
                break;
            case 'result':
                this.readResult(event);
                break;
        }
    }

    /** Closes the reply in progress when the stream ends without a result. */
    public end(): void {
        this.finishReply();
    }
    //#endregion
}
