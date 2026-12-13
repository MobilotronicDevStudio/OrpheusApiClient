import { reactive } from 'vue';
import type { AgentEvent } from '@shared/assistant/llm/chatProvider';
import type { AssistantTurnOutcome } from '@shared/assistant/assistantSettings';
import { runTurn } from '../assistant/turn';
import { IN_APP_CLIENT, type ChangeCard } from '../assistant/changes';

export interface UserItem { id: number; kind: 'user'; text: string }
export interface AssistantItem { id: number; kind: 'assistant'; text: string; thinking: string; streaming: boolean }
export interface ToolItem {
    id: number; kind: 'tool'; callId: string; name: string;
    args: Record<string, unknown>; status: 'running' | 'done' | 'error'; result?: string;
    /** The change card this call produced, for update_request. */
    changeId?: number;
}
export interface NoticeItem { id: number; kind: 'error' | 'notice'; text: string }

export type ChatItem = UserItem | AssistantItem | ToolItem | NoticeItem;

export interface TokenCount {
    input: number;
    output: number;
    cached: number;
}

export interface AssistantChatOptions {
    send: (message: string) => Promise<AssistantTurnOutcome>;
    stop: () => void;
    /** Makes the main-process session forget the conversation. */
    reset: () => Promise<void>;
    t: (key: string) => string;
    /** Called whenever the conversation grows, so the view can scroll to its end. */
    onGrow: () => void;
}

/**
 * The conversation with the assistant: what the user sent, the replies as
 * they stream in, each tool call and its result, and notices.
 *
 * The turn itself runs in the main process, which reports it as events;
 * this class turns those events into the list the panel shows.
 */
export class AssistantChat {
    //#region private
    private readonly options: AssistantChatOptions;
    private readonly state = reactive({
        items: [] as ChatItem[],
        busy: false,
        draft: '',
        tokens: { input: 0, output: 0, cached: 0 } as TokenCount,
    });
    private nextId = 1;
    /** The reply being streamed, until its turn's assistant-message arrives. */
    private current: AssistantItem | null = null;

    private push<T extends ChatItem>(item: Omit<T, 'id'>): T {
        this.state.items.push({ ...item, id: this.nextId++ } as T);
        this.options.onGrow();
        // The reactive proxy, so later changes re-render.
        return this.state.items[this.state.items.length - 1] as T;
    }

    private ensureReply(): AssistantItem {
        this.current ??= this.push<AssistantItem>({ kind: 'assistant', text: '', thinking: '', streaming: true });
        return this.current;
    }

    /** Ends the streamed reply, dropping it when nothing came of it. */
    private finishReply(): void {
        const reply = this.current;
        if (!reply) return;
        reply.streaming = false;
        if (!reply.text.trim() && !reply.thinking.trim()) {
            this.state.items = this.state.items.filter(i => i !== reply);
        }
        this.current = null;
    }

    private findTool(callId: string): ToolItem | undefined {
        return this.state.items.find((i): i is ToolItem => i.kind === 'tool' && i.callId === callId);
    }

    /** A tool still marked running after its turn ended never got a result. */
    private failUnfinishedTools(): void {
        for (const item of this.state.items) if (item.kind === 'tool' && item.status === 'running') item.status = 'error';
    }
    //#endregion

    //#region constructor
    constructor(options: AssistantChatOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    /** The conversation, oldest first. */
    public get items(): ChatItem[] { return this.state.items; }

    public get busy(): boolean { return this.state.busy; }

    public get tokens(): TokenCount { return this.state.tokens; }

    public get draft(): string { return this.state.draft; }
    public set draft(text: string) { this.state.draft = text; }

    /** Change card ids already shown under a tool call. */
    public get linkedCardIds(): Set<number> {
        return new Set(this.state.items.flatMap(i => (i.kind === 'tool' && i.changeId ? [i.changeId] : [])));
    }

    public readonly onEvent = (_event: unknown, event: AgentEvent): void => {
        switch (event.type) {
            case 'text':
                this.ensureReply().text += event.delta;
                break;
            case 'thinking':
                this.ensureReply().thinking += event.delta;
                break;
            case 'tool-call':
                this.ensureReply();
                this.push<ToolItem>({ kind: 'tool', callId: event.call.id, name: event.call.name, args: event.call.arguments, status: 'running' });
                break;
            case 'assistant-message':
                if (this.current) {
                    // The final message is authoritative: the adapter may have
                    // moved leaked reasoning out of the streamed text.
                    this.current.text = event.message.content;
                    if (event.message.thinking) this.current.thinking = event.message.thinking;
                }
                this.finishReply();
                break;
            case 'tool-result': {
                const tool = this.findTool(event.result.toolCallId);
                if (tool) {
                    tool.status = event.result.isError ? 'error' : 'done';
                    tool.result = event.result.content;
                }
                break;
            }
            case 'usage':
                this.state.tokens.input += event.inputTokens ?? 0;
                this.state.tokens.output += event.outputTokens ?? 0;
                this.state.tokens.cached += event.cachedInputTokens ?? 0;
                break;
            case 'error':
                this.finishReply();
                this.push<NoticeItem>({ kind: 'error', text: event.message });
                break;
        }
        this.options.onGrow();
    };

    /**
     * Sends a message and runs the turn. Does nothing while a turn is running
     * or when the message is blank.
     */
    public async send(text = this.state.draft): Promise<void> {
        const message = text.trim();
        if (!message || this.state.busy) return;
        this.state.draft = '';
        this.push<UserItem>({ kind: 'user', text: message });
        this.state.busy = true;
        try {
            const end = await runTurn(() => this.options.send(message));
            this.finishReply();
            if (end.kind === 'notice') this.push<NoticeItem>({ kind: 'notice', text: this.options.t(end.key) });
            if (end.kind === 'failed') this.push<NoticeItem>({ kind: 'error', text: end.message });
        } finally {
            this.state.busy = false;
            this.failUnfinishedTools();
        }
    }

    public stop(): void {
        this.options.stop();
    }

    /** Starts over: the main process forgets the conversation, and the list empties. */
    public async newChat(): Promise<void> {
        await this.options.reset();
        this.state.items = [];
        this.state.tokens = { input: 0, output: 0, cached: 0 };
        this.current = null;
    }

    /**
     * Attaches each new in-app change card to the update_request call that
     * produced it. The call is announced before the tool runs, so it is
     * already in the list.
     */
    public linkCards(cards: readonly ChangeCard[]): void {
        const linked = this.linkedCardIds;
        for (const card of cards) {
            if (card.client !== IN_APP_CLIENT || linked.has(card.id)) continue;
            const tool = this.state.items.find((i): i is ToolItem => i.kind === 'tool' && i.name === 'update_request' && i.status === 'running' && !i.changeId);
            if (tool) tool.changeId = card.id;
        }
        this.options.onGrow();
    }
    //#endregion
}
