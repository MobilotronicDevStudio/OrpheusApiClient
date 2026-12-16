/**
 * The conversations a CLI backend is holding, each in a process of its own.
 * Kept apart from the backend, which Orpheus may recreate between turns.
 */
import type { JsonRpcProcess } from './jsonRpcProcess';

export interface RunningConversation {
    readonly process: JsonRpcProcess;
    /** The MCP endpoint its process was connected to. */
    readonly mcpUrl: string;
}

export class RunningConversations<T extends RunningConversation> {
    //#region private
    private readonly byId = new Map<string, T>();
    //#endregion

    //#region public
    public add(id: string, conversation: T): void {
        this.byId.set(id, conversation);
    }

    /** The conversation, if it can go on with this endpoint; one that can't is ended. */
    public async resume(id: string, mcpUrl: string): Promise<T | undefined> {
        const conversation = this.byId.get(id);
        if (conversation?.process.running && conversation.mcpUrl === mcpUrl) return conversation;
        await this.end(id);
        return undefined;
    }

    public async end(id: string): Promise<void> {
        const conversation = this.byId.get(id);
        this.byId.delete(id);
        await conversation?.process.close();
    }
    //#endregion
}
