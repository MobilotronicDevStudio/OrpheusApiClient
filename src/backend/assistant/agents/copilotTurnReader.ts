/**
 * Turns the session updates of one Copilot turn into Orpheus's agent events.
 *
 * Copilot speaks the Agent Client Protocol: text and thoughts stream in
 * chunks, and a tool call is announced once and then updated until it has
 * completed or failed. Anything unknown is ignored, so a newer Copilot adding
 * updates or fields changes nothing.
 */
import type { AgentEvent } from '../../../shared/assistant/llm/chatProvider';
import type { Json } from './jsonRpcProcess';
import { ReplyBuffer } from './replyBuffer';

/**
 * The name Orpheus's MCP server goes by in Copilot. Not plain "orpheus",
 * which the user may have given Orpheus's external endpoint in their own
 * Copilot setup: the allowlist goes by this name.
 */
export const COPILOT_ORPHEUS_SERVER = 'orpheus_app';

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function count(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export class CopilotTurnReader {
    //#region private
    private readonly emit: (event: AgentEvent) => void;
    private readonly reply: ReplyBuffer;
    /** Orpheus's tool calls still running, by call id, with the tool's name. */
    private readonly running = new Map<string, string>();

    private toolCall(update: Json): void {
        // Copilot names an MCP tool "<server>-<tool>".
        const prefix = `${COPILOT_ORPHEUS_SERVER}-`;
        const title = text(update.title);
        const id = text(update.toolCallId);
        if (!title.startsWith(prefix) || this.running.has(id)) return;
        const name = title.slice(prefix.length);
        this.running.set(id, name);
        const input = update.rawInput;
        this.reply.addToolCall({ id, name, arguments: (input && typeof input === 'object' ? input : {}) as Record<string, unknown> });
    }

    private toolUpdate(update: Json): void {
        const id = text(update.toolCallId);
        const name = this.running.get(id);
        const failed = update.status === 'failed';
        if (name === undefined || (update.status !== 'completed' && !failed)) return;
        this.running.delete(id);
        this.reply.flush();
        const content = CopilotTurnReader.resultText(update);
        this.emit({
            type: 'tool-result',
            result: {
                role: 'tool', toolCallId: id, name,
                content: content || (failed ? 'The tool call failed.' : ''),
                ...(failed ? { isError: true } : {}),
            },
        });
    }

    private static resultText(update: Json): string {
        const blocks = Array.isArray(update.content) ? update.content as Json[] : [];
        const shown = blocks.map(block => text((block.content as Json | undefined)?.text)).filter(Boolean).join('\n');
        return shown || text((update.rawOutput as Json | undefined)?.message);
    }
    //#endregion

    //#region constructor
    constructor(emit: (event: AgentEvent) => void) {
        this.emit = emit;
        this.reply = new ReplyBuffer(emit);
    }
    //#endregion

    //#region public
    /** Reads one `session/update`. */
    public read(update: Json): void {
        switch (update.sessionUpdate) {
            case 'agent_message_chunk':
                this.reply.stream('text', text((update.content as Json | undefined)?.text));
                break;
            case 'agent_thought_chunk':
                this.reply.stream('thinking', text((update.content as Json | undefined)?.text));
                break;
            case 'tool_call':
                this.toolCall(update);
                break;
            case 'tool_call_update':
                this.toolUpdate(update);
                break;
        }
    }

    /** The turn is over: hands on the last reply and, when Copilot gave it, what the turn used. */
    public end(usage?: Json): void {
        this.reply.flush();
        if (!usage) return;
        // Copilot's input count already includes the cached part.
        this.emit({
            type: 'usage',
            inputTokens: count(usage.inputTokens),
            outputTokens: count(usage.outputTokens),
            cachedInputTokens: count(usage.cachedReadTokens),
            cacheWriteTokens: count(usage.cachedWriteTokens),
        });
    }
    //#endregion
}
