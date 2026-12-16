/**
 * A running CLI that speaks JSON-RPC: Codex's app-server, and Copilot's ACP
 * server.
 *
 * Orpheus sends requests and reads the replies and notifications. The CLI can
 * also ask Orpheus things (approvals, user input). Whatever the backend has
 * no answer for is declined, so no turn ever waits on a prompt nobody sees.
 */
import { ProviderError } from '../../../shared/assistant/llm/chatProvider';
import { CliProcess, type CliProcessOptions, type Json } from './cliProcess';

/** An error the CLI answered a request with. */
export class JsonRpcError extends ProviderError {
    constructor(message: string, public readonly code: number | undefined) {
        super(message);
    }
}

export interface JsonRpcProcessOptions extends CliProcessOptions {
    /** Marks every message with the protocol's version; Codex leaves it out. */
    marked?: boolean;
    /** Answers a request from the CLI; undefined declines it. */
    answer?: (method: string, params: Json) => Json | undefined;
}

export class JsonRpcProcess extends CliProcess {
    //#region private
    private readonly marker: Json;
    private readonly answer: JsonRpcProcessOptions['answer'];
    private readonly listeners = new Set<(method: string, params: Json) => void>();
    private nextId = 1;

    private notifyListeners(method: string, params: Json): void {
        for (const listener of this.listeners) listener(method, params);
    }

    private answerRequest(id: unknown, method: string, params: Json): void {
        const result = this.answer?.(method, params);
        this.write({ ...this.marker, id, ...(result ? { result } : { error: { code: -32000, message: 'Orpheus does not answer this request.' } }) });
    }

    private readReply(message: Json): void {
        const error = message.error as { message?: unknown; code?: unknown } | undefined;
        this.settle(String(message.id), error
            ? new JsonRpcError(
                typeof error.message === 'string' ? error.message : `${this.displayName} refused the request.`,
                typeof error.code === 'number' ? error.code : undefined,
            )
            : (message.result ?? {}) as Json);
    }
    //#endregion

    //#region protected
    protected read(message: Json): void {
        if (typeof message.method !== 'string') {
            this.readReply(message);
            return;
        }
        const params = (message.params ?? {}) as Json;
        if (message.id === undefined) this.notifyListeners(message.method, params);
        else this.answerRequest(message.id, message.method, params);
    }

    protected override ended(): void {
        this.notifyListeners('orpheus/exited', {});
    }
    //#endregion

    //#region constructor
    constructor(options: JsonRpcProcessOptions) {
        super(options);
        this.marker = options.marked ? { jsonrpc: '2.0' } : {};
        this.answer = options.answer;
    }
    //#endregion

    //#region public
    /**
     * Sends a request and waits for its reply, for a minute at most unless
     * `untimed`: some requests last as long as the model's turn.
     *
     * @throws JsonRpcError when the CLI answers with an error; ProviderError when it stops or takes too long.
     */
    public request(method: string, params: Json = {}, options: { untimed?: boolean } = {}): Promise<Json> {
        const id = this.nextId++;
        return this.exchange(String(id), { ...this.marker, id, method, params }, options);
    }

    public notify(method: string, params?: Json): void {
        this.write({ ...this.marker, method, ...(params ? { params } : {}) });
    }

    /**
     * Calls `listener` with every notification, and with `orpheus/exited`
     * when the process stops. Returns a function that stops listening.
     */
    public listen(listener: (method: string, params: Json) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    //#endregion
}
