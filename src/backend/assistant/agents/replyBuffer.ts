/**
 * Gathers one reply of a CLI's model. Orpheus's history wants a reply as one
 * assistant message carrying the text and the tool calls made with it,
 * followed by the tools' results, so the parts are held here until the first
 * result arrives or the turn ends.
 */
import type { AgentEvent, ChatToolCall } from '../../../shared/assistant/llm/chatProvider';

export class ReplyBuffer {
    //#region private
    private readonly emit: (event: AgentEvent) => void;
    private text = '';
    private thinking = '';
    private toolCalls: ChatToolCall[] = [];

    private static joined(before: string, added: string): string {
        return before && added ? `${before}\n\n${added}` : before || added;
    }
    //#endregion

    //#region constructor
    constructor(emit: (event: AgentEvent) => void) {
        this.emit = emit;
    }
    //#endregion

    //#region public
    /** Adds a whole message, as a paragraph of its own. */
    public addText(message: string): void {
        this.text = ReplyBuffer.joined(this.text, message);
    }

    public addThinking(summary: string): void {
        this.thinking = ReplyBuffer.joined(this.thinking, summary);
    }

    /** Adds a piece of streamed text, and passes it on at once. */
    public stream(type: 'text' | 'thinking', delta: string): void {
        if (!delta) return;
        this[type] += delta;
        this.emit({ type, delta });
    }

    public addToolCall(call: ChatToolCall): void {
        this.toolCalls.push(call);
        this.emit({ type: 'tool-call', call });
    }

    /** Hands on what was gathered as one assistant message, and starts the next. */
    public flush(): void {
        const { text, thinking, toolCalls } = this;
        this.text = '';
        this.thinking = '';
        this.toolCalls = [];
        if (!text && !thinking && !toolCalls.length) return;
        this.emit({
            type: 'assistant-message',
            message: {
                role: 'assistant',
                content: text,
                ...(thinking ? { thinking } : {}),
                ...(toolCalls.length ? { toolCalls } : {}),
            },
        });
    }
    //#endregion
}
