/**
 * Runs one user turn of the assistant: model → tools → model, until the model
 * answers, the user stops it, or the round limit is reached.
 *
 * Provider-neutral and Electron-free: it talks to a {@link ChatProvider} and a
 * {@link ToolSession}, and reports progress through `onEvent` for the chat
 * panel to render.
 */
import type {
    AgentEvent,
    AgentStopReason,
    AssistantMessage,
    ChatMessage,
    ChatProvider,
    StopReason,
    ToolResultMessage,
} from '../../shared/assistant/llm/chatProvider';

export type { AgentEvent, AgentStopReason };
import type { ToolSession } from './mcpSession';
import { ErrorCommon } from '../../shared/common/errorCommon';

export const DEFAULT_MAX_ROUNDS = 25;

export interface AgentTurnOptions {
    provider: ChatProvider;
    /** Passed to the provider for cache routing; see ChatRequest.conversationId. */
    conversationId?: string;
    model: string;
    system: string;
    tools: ToolSession;
    signal?: AbortSignal;
    maxRounds?: number;
    onEvent?: (event: AgentEvent) => void;
}

export interface AgentTurnResult {
    /** The whole conversation after this turn: history, the new user message, and everything after. */
    messages: ChatMessage[];
    stopReason: AgentStopReason;
    error?: string;
}

/**
 * Runs one turn.
 *
 * The returned history is always well-formed for the next turn: every tool
 * call has a result, even when the turn was stopped or failed between the
 * call and its result; providers reject a history with dangling calls.
 */
export async function runAgentTurn(
    history: ChatMessage[],
    userText: string,
    options: AgentTurnOptions,
): Promise<AgentTurnResult> {
    const { provider, model, system, tools, signal } = options;
    const maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS;
    const emit = options.onEvent ?? (() => {});
    const messages: ChatMessage[] = [...history, { role: 'user', content: userText }];

    for (let round = 0; round < maxRounds; round++) {
        let finished: { stopReason: StopReason; message: AssistantMessage } | undefined;

        try {
            for await (const event of provider.stream({ conversationId: options.conversationId, model, system, messages, tools: tools.tools, signal })) {
                if (event.type === 'done') finished = { stopReason: event.stopReason, message: event.message };
                else emit(event);
            }
        } catch (error) {
            const message = ErrorCommon.messageOf(error);
            emit({ type: 'error', message });
            return { messages, stopReason: 'error', error: message };
        }

        if (!finished) {
            const message = 'The model ended its reply without finishing it.';
            emit({ type: 'error', message });
            return { messages, stopReason: 'error', error: message };
        }

        messages.push(finished.message);
        emit({ type: 'assistant-message', message: finished.message });

        const calls = finished.message.toolCalls ?? [];
        if (finished.stopReason !== 'tool-use' || calls.length === 0) {
            // A reply cut off mid-way (stopped, or out of tokens) can still
            // carry calls; close them so the history stays valid.
            for (const call of calls) {
                const result: ToolResultMessage = {
                    role: 'tool', toolCallId: call.id, name: call.name, content: 'Not run: the reply was cut off.', isError: true,
                };
                messages.push(result);
                emit({ type: 'tool-result', result });
            }
            return { messages, stopReason: finished.stopReason };
        }

        // Calls in one turn run concurrently; results go back in call order.
        const results = await Promise.all(calls.map(async (call): Promise<ToolResultMessage> => {
            if (signal?.aborted) {
                return { role: 'tool', toolCallId: call.id, name: call.name, content: 'Stopped by the user.', isError: true };
            }
            const outcome = await tools.callTool(call.name, call.arguments);
            return { role: 'tool', toolCallId: call.id, name: call.name, content: outcome.content, isError: outcome.isError };
        }));

        for (const result of results) {
            messages.push(result);
            emit({ type: 'tool-result', result });
        }

        if (signal?.aborted) return { messages, stopReason: 'aborted' };
    }

    const message = `Stopped after ${maxRounds} tool rounds. Ask the assistant to continue if needed.`;
    emit({ type: 'error', message });
    return { messages, stopReason: 'max-rounds', error: message };
}
