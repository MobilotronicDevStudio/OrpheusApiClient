/**
 * A running `codex app-server`: Codex's JSON-RPC protocol over the process's
 * standard input and output, one JSON message per line.
 *
 * Orpheus sends requests and reads the replies and notifications. Codex can
 * also ask Orpheus things (approvals, user input); with the approval policy
 * Orpheus sets there should be none, and any that comes is declined, so no
 * turn ever waits on a prompt nobody sees.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { ProviderError } from '../../../shared/assistant/llm/chatProvider';

/** The most of Codex's error output kept, for a message when it fails. */
const STDERR_LIMIT = 8_000;

/** How long a request may take before Orpheus stops waiting. */
const REQUEST_TIMEOUT_MS = 60_000;

export type Json = Record<string, unknown>;

export interface CodexAppServerOptions {
    executable: string;
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
}

interface Pending {
    resolve: (result: Json) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
}

export class CodexAppServer {
    //#region private
    private readonly child: ChildProcessWithoutNullStreams;
    private readonly pending = new Map<number, Pending>();
    private readonly listeners = new Set<(method: string, params: Json) => void>();
    private nextId = 1;
    private buffer = '';
    private stderr = '';
    private exitError: Error | null = null;
    private readonly exited: Promise<void>;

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
            // A request from Codex: nothing Orpheus runs may wait on one.
            this.write({ id, error: { code: -32000, message: 'Orpheus does not answer this request.' } });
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
        const error = message.error as { message?: unknown } | undefined;
        if (error) waiting.reject(new ProviderError(typeof error.message === 'string' ? error.message : 'Codex refused the request.'));
        else waiting.resolve((message.result ?? {}) as Json);
    }

    private write(message: Json): void {
        if (this.exitError) return;
        this.child.stdin.write(JSON.stringify(message) + '\n');
    }

    private failAll(error: Error): void {
        for (const waiting of this.pending.values()) {
            clearTimeout(waiting.timer);
            waiting.reject(error);
        }
        this.pending.clear();
    }
    //#endregion

    //#region constructor
    constructor(options: CodexAppServerOptions) {
        this.child = spawn(options.executable, options.args, {
            cwd: options.cwd,
            env: options.env,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        this.child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
            this.buffer += chunk;
            let end: number;
            while ((end = this.buffer.indexOf('\n')) >= 0) {
                const line = this.buffer.slice(0, end).trim();
                this.buffer = this.buffer.slice(end + 1);
                if (line) this.readLine(line);
            }
        });
        this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
            if (this.stderr.length < STDERR_LIMIT) this.stderr = (this.stderr + chunk).slice(0, STDERR_LIMIT);
        });
        // Closing a pipe Codex already left must not bring Orpheus down.
        this.child.stdin.on('error', () => {});
        this.child.once('error', error => {
            this.exitError = error;
            this.failAll(error);
        });
        // A program that never started has no exit to wait for.
        this.exited = new Promise(resolve => {
            this.child.once('exit', () => resolve());
            this.child.once('error', () => resolve());
        });
        this.child.once('exit', code => {
            this.exitError ??= new ProviderError(`Codex stopped (exit code ${code}).`);
            this.failAll(this.exitError);
            for (const listener of this.listeners) listener('orpheus/exited', {});
        });
    }
    //#endregion

    //#region public
    /** Whether the process is still running. */
    public get running(): boolean {
        return !this.exitError;
    }

    /** What Codex wrote to its error output, for a message when something fails. */
    public get errorOutput(): string {
        return this.stderr;
    }

    /**
     * Sends a request and waits for its reply.
     *
     * @throws ProviderError when Codex answers with an error, stops, or takes too long.
     */
    public request(method: string, params: Json = {}): Promise<Json> {
        if (this.exitError) return Promise.reject(this.exitError);
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new ProviderError(`Codex didn't answer "${method}" in time.`));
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
     * lets Codex exit; it is killed if it lingers.
     */
    public close(): Promise<void> {
        if (this.exitError) return this.exited;
        this.child.stdin.end();
        const kill = setTimeout(() => this.child.kill(), 2_000);
        kill.unref();
        return this.exited.finally(() => clearTimeout(kill));
    }
    //#endregion
}
