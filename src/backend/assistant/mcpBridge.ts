/**
 * Relays MCP messages between a CLI's stdin/stdout and Orpheus's HTTP
 * endpoint, for a CLI that can't reach the endpoint itself: inside WSL,
 * 127.0.0.1 is not Windows' own. The CLI starts this program on Windows,
 * through WSL's interop, so the endpoint never has to leave localhost.
 *
 * It only carries messages. The endpoint's checks and the tools' rules apply
 * to them as to any other client's.
 */
import type { Readable, Writable } from 'node:stream';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { ErrorCommon } from '../../shared/common/errorCommon';

export interface McpBridgeOptions {
    url: string;
    token: string;
    input: Readable;
    output: Writable;
}

export class McpBridge {
    //#region private
    private readonly input: Readable;
    private readonly cli: StdioServerTransport;
    private readonly endpoint: StreamableHTTPClientTransport;

    private async toEndpoint(message: JSONRPCMessage): Promise<void> {
        try {
            await this.endpoint.send(message);
        } catch (error) {
            const reason = ErrorCommon.messageOf(error);
            // Stdout belongs to the protocol. Most CLIs keep stderr in their own log.
            process.stderr.write(`Orpheus didn't take a message: ${reason}\n`);
            // A request must get an answer, or the CLI waits for one until it times out.
            if (!('method' in message) || !('id' in message)) return;
            await this.cli.send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: reason } });
        }
    }

    private async toCli(message: JSONRPCMessage): Promise<void> {
        // The HTTP transport names the agreed version in every later request.
        const version = 'result' in message ? message.result.protocolVersion : undefined;
        if (typeof version === 'string') this.endpoint.setProtocolVersion(version);
        await this.cli.send(message);
    }
    //#endregion

    //#region constructor
    constructor(options: McpBridgeOptions) {
        this.input = options.input;
        this.cli = new StdioServerTransport(options.input, options.output);
        this.endpoint = new StreamableHTTPClientTransport(new URL(options.url), {
            requestInit: { headers: { Authorization: `Bearer ${options.token}` } },
        });
    }
    //#endregion

    //#region public
    /** Relays until the CLI closes its side, then ends the endpoint's session. */
    public async run(): Promise<void> {
        const closed = new Promise<void>(resolve => {
            this.input.once('end', resolve);
            this.input.once('close', resolve);
        });
        this.cli.onmessage = message => void this.toEndpoint(message);
        this.endpoint.onmessage = message => void this.toCli(message);
        await this.endpoint.start();
        await this.cli.start();
        await closed;
        // Best effort: when Orpheus has already stopped, its sessions are gone with it.
        await this.endpoint.terminateSession().catch(() => {});
        await this.endpoint.close();
    }
    //#endregion
}
