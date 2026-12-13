import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BridgeCaller } from '../../../shared/assistant/stateBridgeClient';
import type { BodyStore } from '../../../shared/assistant/responseShaper';
import type { ModelViews } from './modelViews';
import type { RequestIds } from './requestIds';
import type { ToolContext } from './toolContext';

/**
 * A group of the assistant's tools: reading, running, writing or designing.
 * Each tool is registered by a method of its own, named after it.
 */
export abstract class ToolGroup {
    //#region protected
    protected readonly context: ToolContext;

    protected get server(): McpServer {
        return this.context.server;
    }

    protected get bridge(): BridgeCaller {
        return this.context.bridge;
    }

    protected get ids(): RequestIds {
        return this.context.ids;
    }

    protected get bodies(): BodyStore {
        return this.context.bodies;
    }

    protected get views(): ModelViews {
        return this.context.views;
    }
    //#endregion

    //#region constructor
    constructor(context: ToolContext) {
        this.context = context;
    }
    //#endregion

    //#region public
    /** Registers the group's tools on the context's server. */
    public abstract register(): void;
    //#endregion
}
