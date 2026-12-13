/**
 * Connects an MCP client to the assistant's server inside this process, and
 * presents its tools in the provider-neutral shape the agent loop uses.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolDefinition } from '../../shared/assistant/llm/chatProvider';
import { ErrorCommon } from '../../shared/common/errorCommon';

/**
 * The MCP client name of the in-app chat. A CLI backend connects under its
 * own name, so its servers are told to report this one: its changes belong to
 * the in-app chat, not to an outside tool.
 */
export const IN_APP_CLIENT_NAME = 'orpheus-assistant';

export interface ToolCallOutcome {
    /** The tool's text output, already sanitized by the server. */
    content: string;
    isError: boolean;
}

export interface ToolSession {
    tools: ToolDefinition[];
    callTool(name: string, args: Record<string, unknown>): Promise<ToolCallOutcome>;
    close(): Promise<void>;
}

/** Links a client to the server over the SDK's in-memory transport. Connects `server` itself. */
export async function connectInProcess(server: McpServer): Promise<ToolSession> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: IN_APP_CLIENT_NAME, version: '0.1.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const { tools } = await client.listTools();

    return {
        tools: tools.map(tool => ({
            name: tool.name,
            description: tool.description ?? '',
            inputSchema: tool.inputSchema as Record<string, unknown>,
        })),

        async callTool(name, args) {
            try {
                const result = await client.callTool({ name, arguments: args });
                const parts = (result.content ?? []) as { type: string; text?: string }[];
                return {
                    content: parts.filter(p => p.type === 'text').map(p => p.text ?? '').join('\n'),
                    isError: !!result.isError,
                };
            } catch (error) {
                // A protocol failure (unknown tool, invalid arguments) goes back
                // to the model as an error result it can correct, not a crash.
                return { content: ErrorCommon.messageOf(error), isError: true };
            }
        },

        async close() {
            await client.close();
            await server.close();
        },
    };
}
