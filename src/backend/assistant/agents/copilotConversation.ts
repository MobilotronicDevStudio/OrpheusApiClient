/** One conversation with Copilot: its running process, its session, and the turns sent to it. */
import type { AgentTurnRequest } from '../../../shared/assistant/llm/agentBackend';
import type { CopilotTurnReader } from './copilotTurnReader';
import type { Json, JsonRpcProcess } from './jsonRpcProcess';
import type { RunningConversation } from './runningConversations';

/** How long Stop waits for Copilot to end the turn before stopping the process. */
const CANCEL_GRACE_MS = 10_000;

export interface CopilotConversationOptions {
    process: JsonRpcProcess;
    sessionId: string;
    mcpUrl: string;
    /** The model the session started on. */
    model: string;
}

export class CopilotConversation implements RunningConversation {
    //#region private
    private model: string;
    /** Whether Orpheus's instructions were sent, which go with the first message. */
    private instructed = false;

    private async useModel(model: string): Promise<void> {
        if (this.model === model) return;
        await this.process.request('session/set_config_option', { sessionId: this.sessionId, configId: 'model', value: model });
        this.model = model;
    }

    /** The message to send. The protocol has no system prompt, so the first one starts with Orpheus's. */
    private prompt(request: AgentTurnRequest): Json[] {
        const parts = this.instructed ? [request.userText] : [request.system, request.userText];
        this.instructed = true;
        return parts.map(text => ({ type: 'text', text }));
    }

    /** Sends the message and waits for the turn's end, cancelling it when the user stops it. */
    private async send(request: AgentTurnRequest): Promise<Json> {
        const { sessionId } = this;
        let killTimer: NodeJS.Timeout | undefined;
        const cancel = () => {
            this.process.notify('session/cancel', { sessionId });
            // A Copilot that doesn't stop is stopped, and its conversation with it.
            killTimer ??= setTimeout(() => void this.process.close(), CANCEL_GRACE_MS);
        };
        const ended = this.process.request('session/prompt', { sessionId, prompt: this.prompt(request) }, { untimed: true });
        request.signal?.addEventListener('abort', cancel, { once: true });
        if (request.signal?.aborted) cancel();
        try {
            return await ended;
        } finally {
            request.signal?.removeEventListener('abort', cancel);
            clearTimeout(killTimer);
        }
    }
    //#endregion

    //#region constructor
    constructor(options: CopilotConversationOptions) {
        this.process = options.process;
        this.sessionId = options.sessionId;
        this.mcpUrl = options.mcpUrl;
        this.model = options.model;
    }
    //#endregion

    //#region public
    public readonly process: JsonRpcProcess;
    public readonly sessionId: string;
    public readonly mcpUrl: string;

    /**
     * Runs one turn, and returns the protocol's reason for its end.
     *
     * @throws ProviderError when Copilot refuses the turn or stops.
     */
    public async turn(request: AgentTurnRequest, reader: CopilotTurnReader): Promise<unknown> {
        await this.useModel(request.model);
        const stopListening = this.process.listen((method, params) => {
            if (method === 'session/update' && params.sessionId === this.sessionId) reader.read((params.update ?? {}) as Json);
        });
        let usage: Json | undefined;
        try {
            const reply = await this.send(request);
            usage = reply.usage as Json | undefined;
            return reply.stopReason;
        } finally {
            stopListening();
            reader.end(usage);
        }
    }
    //#endregion
}
