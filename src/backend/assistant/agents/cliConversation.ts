/**
 * One conversation with a CLI, held by a process of its own from the first
 * message to the last. The process is the CLI's only memory of it. Each CLI
 * supplies how a message is sent and how a reply is interrupted.
 */
import { randomUUID } from 'node:crypto';
import type { AgentTurnRequest, AgentTurnResult } from '../../../shared/assistant/llm/agentBackend';
import type { CliProcess } from './cliProcess';
import { ConversationRecap } from './conversationRecap';

/** How long Stop waits for the CLI to end the turn before stopping the process. */
const STOP_GRACE_MS = 10_000;

export type CliTurnOutcome = Pick<AgentTurnResult, 'stopReason' | 'error'>;

export abstract class CliConversation<P extends CliProcess = CliProcess> {
    //#region private
    /** Whether the CLI has the conversation so far. Until a turn went through, it may not. */
    private upToDate = false;

    /** What to send: a CLI that takes over a conversation is first told what was said in it. */
    private messageFor(request: AgentTurnRequest): string {
        return this.upToDate ? request.userText : ConversationRecap.before(request.userText, request.history);
    }
    //#endregion

    //#region protected
    protected readonly process: P;

    /**
     * Sends the message and waits for the turn's end. Calls {@link interrupt}
     * itself when the user stopped the turn before there was one to interrupt.
     *
     * @throws ProviderError when the turn fails or the CLI stops.
     */
    protected abstract run(message: string, request: AgentTurnRequest): Promise<CliTurnOutcome>;

    /** Asks the CLI to end the turn in progress, keeping the conversation. */
    protected abstract interrupt(): void;
    //#endregion

    //#region constructor
    constructor(process: P, mcpUrl: string) {
        this.process = process;
        this.mcpUrl = mcpUrl;
    }
    //#endregion

    //#region public
    public readonly id = randomUUID();
    /** The MCP endpoint its process was connected to. */
    public readonly mcpUrl: string;

    public get running(): boolean {
        return this.process.running;
    }

    /**
     * Runs one turn to its end.
     *
     * @throws ProviderError when the turn fails or the CLI stops, unless the user stopped it.
     */
    public async turn(request: AgentTurnRequest): Promise<CliTurnOutcome> {
        const { signal } = request;
        let killTimer: NodeJS.Timeout | undefined;
        const stop = () => {
            this.interrupt();
            // A CLI that doesn't stop is stopped, and the next message starts a new one.
            killTimer ??= setTimeout(() => void this.close(), STOP_GRACE_MS);
        };
        signal?.addEventListener('abort', stop, { once: true });
        try {
            const outcome = await this.run(this.messageFor(request), request);
            this.upToDate = true;
            return signal?.aborted ? { stopReason: 'aborted' } : outcome;
        } catch (error) {
            if (!signal?.aborted) throw error;
            this.upToDate = true;
            return { stopReason: 'aborted' };
        } finally {
            signal?.removeEventListener('abort', stop);
            clearTimeout(killTimer);
        }
    }

    public close(): Promise<void> {
        return this.process.close();
    }
    //#endregion
}
