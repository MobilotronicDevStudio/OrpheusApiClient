/** One conversation with Copilot: a session in its ACP server. */
import { ProviderError } from '../../../shared/assistant/llm/chatProvider';
import type { AgentTurnRequest } from '../../../shared/assistant/llm/agentBackend';
import { CliConversation, type CliTurnOutcome } from './cliConversation';
import type { Json } from './cliProcess';
import { CopilotTurnReader } from './copilotTurnReader';
import type { JsonRpcProcess } from './jsonRpcProcess';

export interface CopilotSession {
    id: string;
    /** The model the session started on. */
    model: string;
}

export class CopilotConversation extends CliConversation<JsonRpcProcess> {
    //#region private
    private readonly sessionId: string;
    private model: string;
    /** Whether Orpheus's instructions were sent, which go with the first message. */
    private instructed = false;

    private async useModel(model: string): Promise<void> {
        if (this.model === model) return;
        await this.process.request('session/set_config_option', { sessionId: this.sessionId, configId: 'model', value: model });
        this.model = model;
    }

    /** The message as the protocol takes it. It has no system prompt, so the first one starts with Orpheus's. */
    private prompt(message: string, system: string): Json[] {
        const parts = this.instructed ? [message] : [system, message];
        this.instructed = true;
        return parts.map(text => ({ type: 'text', text }));
    }

    private static outcome(stopReason: unknown): CliTurnOutcome {
        switch (stopReason) {
            case 'end_turn':
                return { stopReason: 'end' };
            case 'cancelled':
                return { stopReason: 'aborted' };
            case 'max_turn_requests':
                return { stopReason: 'max-rounds', error: 'Copilot stopped after its maximum number of steps. Ask it to continue if needed.' };
            case 'refusal':
                throw new ProviderError('Copilot declined to answer.');
            default:
                throw new ProviderError('Copilot stopped before finishing its reply.');
        }
    }
    //#endregion

    //#region protected
    protected async run(message: string, request: AgentTurnRequest): Promise<CliTurnOutcome> {
        await this.useModel(request.model);
        const { sessionId } = this;
        const reader = new CopilotTurnReader(request.onEvent);
        const stopListening = this.process.listen((method, params) => {
            if (method !== 'session/update' || params.sessionId !== sessionId) return;
            const update = (params.update ?? {}) as Json;
            // Stopped, Copilot adds a notice of its own to the reply.
            if (request.signal?.aborted && update.sessionUpdate === 'agent_message_chunk') return;
            reader.read(update);
        });
        let usage: Json | undefined;
        try {
            const ended = this.process.request('session/prompt', { sessionId, prompt: this.prompt(message, request.system) }, { untimed: true });
            if (request.signal?.aborted) this.interrupt();
            const reply = await ended;
            usage = reply.usage as Json | undefined;
            return CopilotConversation.outcome(reply.stopReason);
        } finally {
            stopListening();
            reader.end(usage);
        }
    }

    protected interrupt(): void {
        this.process.notify('session/cancel', { sessionId: this.sessionId });
    }
    //#endregion

    //#region constructor
    constructor(process: JsonRpcProcess, mcpUrl: string, session: CopilotSession) {
        super(process, mcpUrl);
        this.sessionId = session.id;
        this.model = session.model;
    }
    //#endregion
}
