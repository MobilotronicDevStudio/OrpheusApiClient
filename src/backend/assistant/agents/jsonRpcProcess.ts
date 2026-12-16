/**
 * A running CLI that speaks JSON-RPC over its standard input and output, one
 * JSON message per line: Codex's app-server, and Copilot's ACP server.
 *
 * Orpheus sends requests and reads the replies and notifications. The CLI can
 * also ask Orpheus things (approvals, user input). Whatever the backend has
 * no answer for is declined, so no turn ever waits on a prompt nobody sees.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { ProviderError } from '../../../shared/assistant/llm/chatProvider';

/** The most of the CLI's error output kept, for a message when it fails. */
const STDERR_LIMIT = 8_000;

/** How long a request may take before Orpheus stops waiting. */
const REQUEST_TIMEOUT_MS = 60_000;

export type Json = Record<string, unknown>;

/** An error the CLI answered a request with. */
export class JsonRpcError extends ProviderError {
    constructor(message: string, public readonly code: number | undefined) {
        super(message);
    }
}

export interface JsonRpcProcessOptions {
    /** The name the user knows the CLI by. */
    displayName: string;
    /** Marks every message with the protocol's version; Codex leaves it out. */
    marked?: boolean;
    /** Answers a request from the CLI; undefined declines it. */
    answer?: (method: string, params: Json) => Json | undefined;
    executable: string;
    args: string[];
    cwd?: string;
    env: NodeJS.ProcessEnv;
}

interface Pending {
    resolve: (result: Json) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout | undefined;
}

export class JsonRpcProcess {
    //#region private
    private readonly options: JsonRpcProcessOptions;
    private child: ChildProcessWithoutNullStreams | null = null;
    private readonly pending = new Map<number, Pending>();
    private readonly listeners = new Set<(method: string, params: Json) => void>();
    private nextId = 1;
    private buffer = '';
    private stderr = '';
    private exitError: Error | null = null;
    private exited: Promise<void> = Promise.resolve();

    private readOutput(chunk: string): void {
        this.buffer += chunk;
        let end: number;
        while ((end = this.buffer.indexOf('\n')) >= 0) {
            const line = this.buffer.slice(0, end).trim();
            this.buffer = this.buffer.slice(end + 1);
            if (line) this.readLine(line);
        }
    }

    private readLine(line: string): void {
        let message: Json;
        try {
            message = JSON.parse(line) as Json;
        } catch {
            return;
        }
        const id = message.id;
        const method = typeof message.method === 'string' ? message.method : undefined;
        if (method && id !== undefined) {
            const result = this.options.answer?.(method, (message.params ?? {}) as Json);
            this.write(result ? { id, result } : { id, error: { code: -32000, message: 'Orpheus does not answer this request.' } });
            return;
        }
        if (method) {
            const params = (message.params ?? {}) as Json;
            for (const listener of this.listeners) listener(method, params);
            return;
        }
        if (typeof id !== 'number') return;
        const waiting = this.pending.get(id);
        if (!waiting) return;
        this.pending.delete(id);
        clearTimeout(waiting.timer);
        const error = message.error as { message?: unknown; code?: unknown } | undefined;
        if (error) {
            waiting.reject(new JsonRpcError(
                typeof error.message === 'string' ? error.message : `${this.options.displayName} refused the request.`,
                typeof error.code === 'number' ? error.code : undefined,
            ));
            return;
        }
        waiting.resolve((message.result ?? {}) as Json);
    }

    private write(message: Json): void {
        if (!this.running) return;
        this.child!.stdin.write(JSON.stringify(this.options.marked ? { jsonrpc: '2.0', ...message } : message) + '\n');
    }

    private failAll(error: Error): void {
        for (const waiting of this.pending.values()) {
            clearTimeout(waiting.timer);
            waiting.reject(error);
        }
        this.pending.clear();
    }

    /** Fails what still waits when the process ends, or never started. */
    private watchExit(child: ChildProcessWithoutNullStreams): void {
        child.once('error', error => {
            this.exitError = error;
            this.failAll(error);
        });
        // A program that never started has no exit to wait for.
        this.exited = new Promise(resolve => {
            child.once('exit', () => resolve());
            child.once('error', () => resolve());
        });
        child.once('exit', code => {
            this.exitError ??= new ProviderError(`${this.options.displayName} stopped (exit code ${code}).`);
            this.failAll(this.exitError);
            for (const listener of this.listeners) listener('orpheus/exited', {});
        });
    }
    //#endregion

    //#region constructor
    constructor(options: JsonRpcProcessOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    /** Whether the process has started and not ended. */
    public get running(): boolean {
        return !!this.child && !this.exitError;
    }

    /** What the CLI wrote to its error output, for a message when something fails. */
    public get errorOutput(): string {
        return this.stderr;
    }

    /** Starts the CLI. One that can't start fails the first request. */
    public start(): void {
        const { executable, args, cwd, env } = this.options;
        this.child = spawn(executable, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        this.child.stdout.setEncoding('utf8').on('data', (chunk: string) => this.readOutput(chunk));
        this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
            if (this.stderr.length < STDERR_LIMIT) this.stderr = (this.stderr + chunk).slice(0, STDERR_LIMIT);
        });
        // Closing a pipe the CLI already left must not bring Orpheus down.
        this.child.stdin.on('error', () => {});
        this.watchExit(this.child);
    }

    /**
     * Sends a request and waits for its reply, for a minute at most unless
     * `untimed`: some requests last as long as the model's turn.
     *
     * @throws ProviderError when the CLI answers with an error, stops, or takes too long.
     */
    public request(method: string, params: Json = {}, options: { untimed?: boolean } = {}): Promise<Json> {
        if (!this.running) return Promise.reject(this.exitError ?? new Error(`${this.options.displayName} was not started.`));
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = options.untimed ? undefined : setTimeout(() => {
                this.pending.delete(id);
                reject(new ProviderError(`${this.options.displayName} didn't answer "${method}" in time.`));
            }, REQUEST_TIMEOUT_MS);
            this.pending.set(id, { resolve, reject, timer });
            this.write({ id, method, params });
        });
    }

    public notify(method: string, params?: Json): void {
        this.write(params ? { method, params } : { method });
    }

    /**
     * Calls `listener` with every notification, and with `orpheus/exited`
     * when the process stops. Returns a function that stops listening.
     */
    public listen(listener: (method: string, params: Json) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /**
     * Ends the process, and resolves once it has exited: closing its input
     * lets the CLI exit; it is killed if it lingers.
     */
    public close(): Promise<void> {
        const { child } = this;
        if (!child || this.exitError) return this.exited;
        child.stdin.end();
        const kill = setTimeout(() => child.kill(), 2_000);
        kill.unref();
        return this.exited.finally(() => clearTimeout(kill));
    }
    //#endregion
}
