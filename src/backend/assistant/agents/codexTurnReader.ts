/**
 * Turns the notifications of one Codex turn into Orpheus's agent events.
 *
 * Codex reports a turn as items: the model's messages, its reasoning, and
 * its calls to MCP tools. Text streams as deltas while an item runs; the
 * finished item holds the whole of it. Orpheus's history wants a reply as
 * one assistant message carrying the text and the tool calls made with it,
 * followed by the tools' results, so the reader gathers a reply until its
 * first tool result arrives or the turn ends.
 *
 * Only notifications for this reader's turn count; anything unknown is
 * ignored, so a newer Codex adding items or fields changes nothing.
 */
import type { AgentEvent, AgentStopReason, ChatToolCall } from '../../../shared/assistant/llm/chatProvider';
import type { Json } from './codexAppServer';

/** The name Orpheus's MCP server goes by in Codex's configuration. */
export const ORPHEUS_SERVER = 'orpheus';

export type CodexTurnOutcome =
    | { kind: 'end' }
    | { kind: 'aborted' }
    | { kind: 'error'; message: string };

interface PendingReply {
    text: string;
    thinking: string;
    toolCalls: ChatToolCall[];
}

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function count(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** The text of an MCP tool result's content blocks. */
function resultText(result: unknown): string {
    const content = (result as { content?: unknown } | null)?.content;
    if (!Array.isArray(content)) return '';
    return content
        .map(block => (block as { type?: unknown; text?: unknown }).type === 'text' ? text((block as { text?: unknown }).text) : '')
        .filter(Boolean)
        .join('\n');
}

export class CodexTurnReader {
    //#region private
    private readonly emit: (event: AgentEvent) => void;
    private turnId: string | undefined;
    /**
     * Notifications that came before Codex said which turn it started. Its
     * reply and the turn's first notifications can arrive together, and only
     * once the id is known can another turn's be told apart.
     */
    private early: [string, Json][] = [];
    private reply: PendingReply | null = null;
    private finished: CodexTurnOutcome | null = null;
    /** The last error Codex reported without retrying, for a turn that then fails. */
    private lastError: string | undefined;

    private pending(): PendingReply {
        this.reply ??= { text: '', thinking: '', toolCalls: [] };
        return this.reply;
    }

    /** Hands on the reply gathered so far as one assistant message. */
    private flush(): void {
        const reply = this.reply;
        this.reply = null;
        if (!reply || (!reply.text && !reply.thinking && !reply.toolCalls.length)) return;
        this.emit({
            type: 'assistant-message',
            message: {
                role: 'assistant',
                content: reply.text,
                ...(reply.thinking ? { thinking: reply.thinking } : {}),
                ...(reply.toolCalls.length ? { toolCalls: reply.toolCalls } : {}),
            },
        });
    }

    private forThisTurn(params: Json): boolean {
        const turnId = typeof params.turnId === 'string' ? params.turnId : (params.turn as Json | undefined)?.id;
        return turnId === undefined || turnId === this.turnId;
    }

    private itemStarted(item: Json): void {
        if (item.type !== 'mcpToolCall' || item.server !== ORPHEUS_SERVER) return;
        const call: ChatToolCall = {
            id: text(item.id),
            name: text(item.tool),
            arguments: (item.arguments && typeof item.arguments === 'object' ? item.arguments : {}) as Record<string, unknown>,
        };
        this.pending().toolCalls.push(call);
        this.emit({ type: 'tool-call', call });
    }

    private itemCompleted(item: Json): void {
        switch (item.type) {
            case 'agentMessage': {
                const reply = this.pending();
                const message = text(item.text);
                if (message) reply.text = reply.text ? `${reply.text}\n\n${message}` : message;
                break;
            }
            case 'reasoning': {
                const summary = Array.isArray(item.summary) ? item.summary.map(text).filter(Boolean).join('\n\n') : '';
                if (summary) {
                    const reply = this.pending();
                    reply.thinking = reply.thinking ? `${reply.thinking}\n\n${summary}` : summary;
                }
                break;
            }
            case 'mcpToolCall': {
                if (item.server !== ORPHEUS_SERVER) break;
                this.flush();
                const failed = item.status === 'failed';
                const error = (item.error as { message?: unknown } | null)?.message;
                this.emit({
                    type: 'tool-result',
                    result: {
                        role: 'tool',
                        toolCallId: text(item.id),
                        name: text(item.tool),
                        content: failed ? text(error) || 'The tool call failed.' : resultText(item.result),
                        ...(failed ? { isError: true } : {}),
                    },
                });
                break;
            }
        }
    }

    private turnCompleted(turn: Json): void {
        this.flush();
        switch (turn.status) {
            case 'completed':
                this.finished = { kind: 'end' };
                break;
            case 'interrupted':
                this.finished = { kind: 'aborted' };
                break;
            default: {
                const message = text((turn.error as Json | null)?.message) || this.lastError || 'Codex could not finish its reply.';
                this.finished = { kind: 'error', message };
            }
        }
    }
    //#endregion

    //#region constructor
    constructor(emit: (event: AgentEvent) => void) {
        this.emit = emit;
    }
    //#endregion

    //#region public
    /** How the turn ended; null while it runs. */
    public get outcome(): CodexTurnOutcome | null {
        return this.finished;
    }

    /** Reads only this turn's notifications, including those held back until now. */
    public setTurn(turnId: string): void {
        this.turnId = turnId;
        const early = this.early;
        this.early = [];
        for (const [method, params] of early) this.read(method, params);
    }

    public read(method: string, params: Json): void {
        if (this.finished) return;
        if (!this.turnId && method !== 'orpheus/exited') {
            this.early.push([method, params]);
            return;
        }
        if (!this.forThisTurn(params)) return;
        switch (method) {
            case 'item/agentMessage/delta': {
                const delta = text(params.delta);
                if (delta) this.emit({ type: 'text', delta });
                break;
            }
            case 'item/reasoning/summaryTextDelta': {
                const delta = text(params.delta);
                if (delta) this.emit({ type: 'thinking', delta });
                break;
            }
            case 'item/started':
                this.itemStarted((params.item ?? {}) as Json);
                break;
            case 'item/completed':
                this.itemCompleted((params.item ?? {}) as Json);
                break;
            case 'thread/tokenUsage/updated': {
                const last = ((params.tokenUsage as Json | undefined)?.last ?? {}) as Json;
                // Codex's input count already includes the cached part.
                this.emit({
                    type: 'usage',
                    inputTokens: count(last.inputTokens),
                    outputTokens: count(last.outputTokens),
                    cachedInputTokens: count(last.cachedInputTokens),
                    cacheWriteTokens: count(last.cacheWriteInputTokens),
                });
                break;
            }
            case 'error': {
                const error = (params.error ?? {}) as Json;
                if (params.willRetry !== true) this.lastError = text(error.message) || this.lastError;
                break;
            }
            case 'turn/completed':
                this.turnCompleted((params.turn ?? {}) as Json);
                break;
            case 'orpheus/exited':
                this.flush();
                this.finished = { kind: 'error', message: this.lastError ?? 'Codex stopped before finishing its reply.' };
                break;
        }
    }

    /** The stop reason for the outcome. */
    public static stopReason(outcome: CodexTurnOutcome): AgentStopReason {
        return outcome.kind === 'end' ? 'end' : outcome.kind === 'aborted' ? 'aborted' : 'error';
    }
    //#endregion
}
