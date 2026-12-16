/** One conversation with Codex: a thread in its app-server. */
import { ProviderError } from '../../../shared/assistant/llm/chatProvider';
import type { AgentTurnRequest } from '../../../shared/assistant/llm/agentBackend';
import { CliConversation, type CliTurnOutcome } from './cliConversation';
import type { Json } from './cliProcess';
import { CodexTurnReader } from './codexTurnReader';
import type { JsonRpcProcess } from './jsonRpcProcess';

export class CodexConversation extends CliConversation<JsonRpcProcess> {
    //#region private
    private readonly threadId: string;
    /** The turn in progress, once Codex has named it. */
    private turnId: string | undefined;

    private async startTurn(message: string, model: string): Promise<string> {
        const reply = await this.process.request('turn/start', {
            threadId: this.threadId,
            model,
            input: [{ type: 'text', text: message }],
        });
        const id = (reply.turn as Json | undefined)?.id;
        if (typeof id !== 'string') throw new ProviderError("Codex didn't start the turn.");
        return id;
    }
    //#endregion

    //#region protected
    protected async run(message: string, request: AgentTurnRequest): Promise<CliTurnOutcome> {
        const reader = new CodexTurnReader(request.onEvent);
        let resolveEnded = () => {};
        const ended = new Promise<void>(resolve => { resolveEnded = resolve; });
        const stopListening = this.process.listen((method, params) => {
            reader.read(method, params);
            if (reader.outcome) resolveEnded();
        });
        try {
            this.turnId = await this.startTurn(message, request.model);
            // Notifications held back until the turn had a name may already hold its end.
            reader.setTurn(this.turnId);
            if (!reader.outcome) {
                if (request.signal?.aborted) this.interrupt();
                await ended;
            }
        } finally {
            this.turnId = undefined;
            stopListening();
        }
        const outcome = reader.outcome!;
        if (outcome.kind === 'error') throw new ProviderError(outcome.message);
        return { stopReason: outcome.kind };
    }

    protected interrupt(): void {
        if (!this.turnId) return;
        // One that fails leaves the turn running, which the grace period then ends.
        void this.process.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }).catch(() => {});
    }
    //#endregion

    //#region constructor
    constructor(process: JsonRpcProcess, mcpUrl: string, threadId: string) {
        super(process, mcpUrl);
        this.threadId = threadId;
    }
    //#endregion
}
