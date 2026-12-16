/** One conversation with Claude Code. */
import { ProviderError } from '../../../shared/assistant/llm/chatProvider';
import type { AgentTurnRequest } from '../../../shared/assistant/llm/agentBackend';
import { CliConversation, type CliTurnOutcome } from './cliConversation';
import type { ClaudeProcess } from './claudeProcess';
import { ClaudeStreamReader } from './claudeStreamReader';

export class ClaudeConversation extends CliConversation<ClaudeProcess> {
    //#region private
    private model: string;

    private async useModel(model: string): Promise<void> {
        if (this.model === model) return;
        await this.process.control({ subtype: 'set_model', model });
        this.model = model;
    }

    private static outcome(reader: ClaudeStreamReader): CliTurnOutcome {
        const { outcome } = reader;
        switch (outcome?.kind) {
            case 'success':
                return { stopReason: 'end' };
            case 'max-turns':
                return { stopReason: 'max-rounds', error: 'Claude Code stopped after its maximum number of steps. Ask it to continue if needed.' };
            default:
                throw new ProviderError(outcome?.message ?? 'Claude Code stopped before finishing its reply.');
        }
    }
    //#endregion

    //#region protected
    protected async run(message: string, request: AgentTurnRequest): Promise<CliTurnOutcome> {
        await this.useModel(request.model);
        const reader = new ClaudeStreamReader(request.onEvent);
        const stopListening = this.process.listen(event => reader.read(event));
        try {
            const ended = this.process.send(message);
            if (request.signal?.aborted) this.interrupt();
            await ended;
        } finally {
            stopListening();
            reader.end();
        }
        return ClaudeConversation.outcome(reader);
    }

    protected interrupt(): void {
        // One that fails leaves the turn running, which the grace period then ends.
        void this.process.control({ subtype: 'interrupt' }).catch(() => {});
    }
    //#endregion

    //#region constructor
    constructor(process: ClaudeProcess, mcpUrl: string, model: string) {
        super(process, mcpUrl);
        this.model = model;
    }
    //#endregion
}
