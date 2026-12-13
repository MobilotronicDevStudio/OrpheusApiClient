/**
 * Entry point for the assistant in the main process.
 *
 * The in-app chat and every external client connect to a server built here;
 * the server reaches app state only through the window's state bridge.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BodyStore } from '../../shared/assistant/responseShaper';
import type { BridgeCaller } from '../../shared/assistant/stateBridgeClient';
import type { ScriptSyntaxChecker } from '../../shared/scripting/scriptContext';
import { createAssistantMcpServer, type ApprovalMode } from './assistantMcpServer';

export { createAssistantMcpServer, type ApprovalMode } from './assistantMcpServer';

export interface AppServerOptions {
    /**
     * The conversation's body store. One per conversation: handles from
     * another chat never resolve. A new one when not given.
     */
    bodies?: BodyStore;
    clientName?: string;
}

/** Builds assistant servers wired to the live app, one per conversation. */
export class AppAssistantServers {
    //#region private
    private readonly bridge: BridgeCaller;
    private readonly scripts: ScriptSyntaxChecker;
    //#endregion

    //#region constructor
    constructor(bridge: BridgeCaller, scripts: ScriptSyntaxChecker) {
        this.bridge = bridge;
        this.scripts = scripts;
    }
    //#endregion

    //#region public
    /** `approvalMode` is read on every run, so a settings change applies at once. */
    public create(approvalMode: () => ApprovalMode, options: AppServerOptions = {}): McpServer {
        return createAssistantMcpServer({
            bridge: this.bridge,
            scripts: this.scripts,
            approvalMode,
            bodies: options.bodies ?? new BodyStore(),
            clientName: options.clientName,
        });
    }
    //#endregion
}
