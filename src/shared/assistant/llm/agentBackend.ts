/**
 * The contract for an assistant backend that runs its own agent loop: a
 * coding-agent CLI the user has installed and signed in to.
 *
 * Unlike a {@link ChatProvider}, which returns one model reply at a time and
 * leaves tool calls to Orpheus's agent loop, an agent backend runs the whole
 * turn itself. It reaches Orpheus only through the MCP endpoint it is given,
 * so every tool call still passes the MCP server's sanitizing and approvals.
 */
import type { AgentEvent, AgentStopReason, ChatMessage, ModelInfo } from './chatProvider';

/** Where the backend finds Orpheus's tools for this conversation. */
export interface AgentMcpAccess {
    url: string;
    /**
     * The endpoint's bearer token. Handed to the CLI through its environment,
     * never its command line, which other programs on the machine can read.
     */
    token: string;
}

export interface AgentTurnRequest {
    model: string;
    system: string;
    userText: string;
    /** The conversation before this message, for a backend that lost it and has to start a new one. */
    history: readonly ChatMessage[];
    /** The backend's own id for the conversation, from the previous turn; absent on the first. */
    resumeId?: string;
    mcp: AgentMcpAccess;
    signal?: AbortSignal;
    onEvent: (event: AgentEvent) => void;
}

export interface AgentTurnResult {
    stopReason: AgentStopReason;
    /** The id that continues this conversation on the next turn. */
    resumeId?: string;
    error?: string;
}

export interface AgentBackend {
    readonly kind: 'agent';
    readonly id: string;
    /** Where it runs, when not on this computer itself. A conversation can't follow it elsewhere. */
    readonly place?: string;
    listModels(): Promise<ModelInfo[]>;
    /** Runs one user turn to its end. Never rejects: failures come back in the result. */
    runTurn(request: AgentTurnRequest): Promise<AgentTurnResult>;
    /**
     * The conversation with this resume id is over: release what the backend
     * keeps for it, such as a CLI process. Never rejects.
     */
    endConversation?(resumeId: string): Promise<void>;
}

export function isAgentBackend(value: { id: string }): value is AgentBackend {
    return (value as Partial<AgentBackend>).kind === 'agent';
}
