/**
 * A private MCP endpoint for one conversation with an agent backend.
 *
 * The CLI runs as a separate process, so it reaches Orpheus's tools over
 * HTTP, through the same guarded endpoint external clients use: localhost
 * only, no browser origins, bearer token. This one is separate from the
 * user's external endpoint, which can stay off. It listens on a free port,
 * has its own token, and lives only as long as the conversation.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AgentMcpAccess } from '../../../shared/assistant/llm/agentBackend';
import { ExternalMcpEndpoint, generateToken } from '../externalMcpEndpoint';

export interface AgentEndpointOptions {
    /** Builds the server for each MCP session the CLI opens; it opens a new one on every turn. */
    createServer: () => McpServer;
}

export class AgentEndpoint {
    //#region private
    private endpoint: ExternalMcpEndpoint | null = null;
    private readonly token = generateToken();
    private readonly createServer: () => McpServer;
    //#endregion

    //#region constructor
    constructor(options: AgentEndpointOptions) {
        this.createServer = options.createServer;
    }
    //#endregion

    //#region public
    /** Starts listening on first use; later calls return the same access. */
    public async start(): Promise<AgentMcpAccess> {
        if (!this.endpoint) {
            const endpoint = new ExternalMcpEndpoint({ port: 0, token: this.token, createServer: this.createServer });
            await endpoint.start();
            this.endpoint = endpoint;
        }
        return { url: this.endpoint.url, token: this.token };
    }

    public async stop(): Promise<void> {
        const endpoint = this.endpoint;
        this.endpoint = null;
        await endpoint?.stop();
    }
    //#endregion
}
