/**
 * A running Claude Code that takes one user message after another on its
 * stream-json input. Control requests (stop, change the model, describe
 * yourself) travel on the same streams, also while it is answering.
 */
import { ProviderError } from '../../../shared/assistant/llm/chatProvider';
import { CliProcess, type Json } from './cliProcess';

/** The exchange that a turn's `result` event answers; control requests are numbered. */
const TURN = 'turn';

export class ClaudeProcess extends CliProcess {
    //#region private
    private readonly listeners = new Set<(event: Json) => void>();
    private nextId = 1;

    private readControlReply(reply: Json): void {
        this.settle(String(reply.request_id), reply.subtype === 'success'
            ? (reply.response ?? {}) as Json
            : new ProviderError(typeof reply.error === 'string' ? reply.error : `${this.displayName} refused the request.`));
    }
    //#endregion

    //#region protected
    protected read(event: Json): void {
        if (event.type === 'control_response') {
            this.readControlReply((event.response ?? {}) as Json);
            return;
        }
        for (const listener of this.listeners) listener(event);
        if (event.type === 'result') this.settle(TURN, event);
    }

    /** Claude Code explains a failed start on stderr only. */
    protected override describeExit(code: number | null, stderr: string): string {
        return stderr ? `${this.displayName} stopped: ${stderr}` : super.describeExit(code, stderr);
    }
    //#endregion

    //#region public
    /** @throws ProviderError when Claude Code refuses, stops, or takes too long. */
    public control(request: Json): Promise<Json> {
        const id = `orpheus-${this.nextId++}`;
        return this.exchange(id, { type: 'control_request', request_id: id, request });
    }

    /**
     * Sends a user message, and resolves when its turn is over. One at a time.
     *
     * @throws ProviderError when Claude Code stops before that.
     */
    public async send(text: string): Promise<void> {
        await this.exchange(TURN, { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }, { untimed: true });
    }

    /** Calls `listener` with every event. Returns a function that stops listening. */
    public listen(listener: (event: Json) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    //#endregion
}
