/**
 * The conversations CLIs are holding, each in a process of its own. Kept
 * apart from the backends, which Orpheus may recreate between turns.
 */
import type { CliConversation } from './cliConversation';

export class RunningConversations {
    //#region private
    private readonly byId = new Map<string, CliConversation>();
    //#endregion

    //#region public
    public add(conversation: CliConversation): void {
        this.byId.set(conversation.id, conversation);
    }

    /** The conversation, if it can go on with this endpoint; one that can't is ended. */
    public async resume(id: string, mcpUrl: string): Promise<CliConversation | undefined> {
        const conversation = this.byId.get(id);
        if (conversation?.running && conversation.mcpUrl === mcpUrl) return conversation;
        await this.end(id);
        return undefined;
    }

    public async end(id: string): Promise<void> {
        const conversation = this.byId.get(id);
        this.byId.delete(id);
        await conversation?.close();
    }
    //#endregion
}
