/**
 * The app's single external MCP endpoint: starts, stops and restarts it as the
 * settings change, and describes how a client connects to it.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ExternalMcpEndpoint } from './externalMcpEndpoint';
import type { EndpointToken } from './endpointToken';
import type { AssistantSettings, ExternalEndpointStatus } from '../../shared/assistant/assistantSettings';
import { ErrorCommon } from '../../shared/common/errorCommon';

export class ExternalEndpoint {
    //#region private
    private readonly token: EndpointToken;
    private readonly createServer: () => McpServer;
    private endpoint: ExternalMcpEndpoint | null = null;
    private runningPort: number | null = null;
    private lastError: string | undefined;
    /** The last step asked for. Each waits for the one before, so two can't start the endpoint at once. */
    private lastStep: Promise<void> = Promise.resolve();

    private next(step: () => Promise<void>): Promise<void> {
        const done = this.lastStep.then(step);
        this.lastStep = done.catch(() => {});
        return done;
    }

    private async bringInLine(settings: AssistantSettings): Promise<void> {
        const { enabled, port } = settings.external;

        if (this.endpoint && (!enabled || this.runningPort !== port)) await this.close();
        if (!enabled) {
            this.lastError = undefined;
            return;
        }
        if (this.endpoint) return;

        const candidate = new ExternalMcpEndpoint({ port, token: await this.token.current(), createServer: this.createServer });
        try {
            await candidate.start();
            this.endpoint = candidate;
            this.runningPort = port;
            this.lastError = undefined;
        } catch (error) {
            this.lastError = ErrorCommon.messageOf(error);
        }
    }

    private async close(): Promise<void> {
        const endpoint = this.endpoint;
        this.endpoint = null;
        this.runningPort = null;
        await endpoint?.stop();
    }
    //#endregion

    //#region constructor
    /** `createServer` is called for every client session, so each gets its own server and body store. */
    constructor(token: EndpointToken, createServer: () => McpServer) {
        this.token = token;
        this.createServer = createServer;
    }
    //#endregion

    //#region public
    /** Brings the endpoint in line with the settings. Safe to call repeatedly. */
    public apply(settings: AssistantSettings): Promise<void> {
        return this.next(() => this.bringInLine(settings));
    }

    /** Replaces the token and restarts; already-registered clients stop working until updated. */
    public regenerateToken(settings: AssistantSettings): Promise<void> {
        return this.next(async () => {
            await this.token.regenerate();
            await this.close();
            await this.bringInLine(settings);
        });
    }

    public async status(settings: AssistantSettings): Promise<ExternalEndpointStatus> {
        const status: ExternalEndpointStatus = {
            enabled: settings.external.enabled,
            running: this.endpoint !== null,
            tokenPersisted: this.token.persisted,
            ...(this.lastError ? { error: this.lastError } : {}),
        };
        if (!this.endpoint) return status;

        const url = this.endpoint.url;
        const token = await this.token.current();
        status.url = url;
        status.claudeCommand = `claude mcp add --scope user --transport http orpheus ${url} --header "Authorization: Bearer ${token}"`;
        status.jsonConfig = JSON.stringify({
            mcpServers: { orpheus: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } },
        }, null, 2);
        return status;
    }

    public stop(): Promise<void> {
        return this.next(() => this.close());
    }
    //#endregion
}
