/**
 * A CLI kept running for as long as Orpheus needs it, which takes and gives
 * one JSON message per line. What the messages mean is each protocol's own.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { ProviderError } from '../../../shared/assistant/llm/chatProvider';
import type { CliLaunch } from './cliHost';

/** The most of the CLI's error output kept, for a message when it fails. */
const STDERR_LIMIT = 8_000;

/** How long a request may take before Orpheus stops waiting. */
const REQUEST_TIMEOUT_MS = 60_000;

/** How long to wait for a stopped CLI's last output, which its own child processes can hold open. */
const LAST_OUTPUT_MS = 500;

export type Json = Record<string, unknown>;

export interface CliProcessOptions extends CliLaunch {
    /** The name the user knows the CLI by. */
    displayName: string;
}

interface Pending {
    resolve: (reply: Json) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout | undefined;
}

export abstract class CliProcess {
    //#region private
    private readonly options: CliProcessOptions;
    private readonly pending = new Map<string, Pending>();
    private child: ChildProcessWithoutNullStreams | null = null;
    private buffer = '';
    private stderr = '';
    private hasExited = false;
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
        let message: unknown;
        try {
            message = JSON.parse(line);
        } catch {
            // Not a message: some CLIs print a warning among them.
            return;
        }
        if (message && typeof message === 'object' && !Array.isArray(message)) this.read(message as Json);
    }

    private watchExit(child: ChildProcessWithoutNullStreams): void {
        // A program that never started has no exit to wait for.
        this.exited = new Promise(resolve => {
            child.once('exit', () => resolve());
            child.once('error', () => resolve());
        });
        child.once('error', error => {
            this.hasExited = true;
            this.fail(error);
        });
        child.once('exit', code => {
            this.hasExited = true;
            const fail = () => this.fail(new ProviderError(this.describeExit(code, this.stderr.trim())));
            const timer = setTimeout(fail, LAST_OUTPUT_MS);
            child.once('close', () => {
                clearTimeout(timer);
                fail();
            });
        });
    }

    /** Fails everything still waiting for the process, once. */
    private fail(error: Error): void {
        if (this.exitError) return;
        this.exitError = error;
        for (const waiting of this.pending.values()) {
            clearTimeout(waiting.timer);
            waiting.reject(error);
        }
        this.pending.clear();
        this.ended();
    }
    //#endregion

    //#region protected
    protected get displayName(): string {
        return this.options.displayName;
    }

    /** Reads one message from the CLI. */
    protected abstract read(message: Json): void;

    /** Called once when the process has ended and its output was read. */
    protected ended(): void {}

    protected describeExit(code: number | null, _stderr: string): string {
        return `${this.displayName} stopped (exit code ${code}).`;
    }

    protected write(message: Json): void {
        if (this.running) this.child!.stdin.write(`${JSON.stringify(message)}\n`);
    }

    /**
     * Sends a message and waits for {@link settle} with the same id, for a
     * minute at most unless `untimed`.
     *
     * @throws ProviderError when the CLI answers with an error, stops, or takes too long.
     */
    protected exchange(id: string, message: Json, options: { untimed?: boolean } = {}): Promise<Json> {
        if (!this.running) return Promise.reject(this.exitError ?? new ProviderError(`${this.displayName} is not running.`));
        return new Promise((resolve, reject) => {
            const timer = options.untimed ? undefined : setTimeout(() => {
                this.settle(id, new ProviderError(`${this.displayName} didn't answer in time.`));
            }, REQUEST_TIMEOUT_MS);
            this.pending.set(id, { resolve, reject, timer });
            this.write(message);
        });
    }

    /** Answers the exchange with this id; one that nobody waits for is ignored. */
    protected settle(id: string, reply: Json | Error): void {
        const waiting = this.pending.get(id);
        if (!waiting) return;
        this.pending.delete(id);
        clearTimeout(waiting.timer);
        if (reply instanceof Error) waiting.reject(reply);
        else waiting.resolve(reply);
    }
    //#endregion

    //#region constructor
    constructor(options: CliProcessOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    /** Whether the process has started and not ended. */
    public get running(): boolean {
        return !!this.child && !this.hasExited;
    }

    /** Starts the CLI. One that can't start fails the first exchange. */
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
     * Ends the process, and resolves once it has exited: closing its input
     * lets the CLI exit; it is killed if it lingers.
     */
    public close(): Promise<void> {
        const { child } = this;
        if (!child || this.hasExited) return this.exited;
        child.stdin.end();
        const kill = setTimeout(() => child.kill(), 2_000);
        kill.unref();
        return this.exited.finally(() => clearTimeout(kill));
    }
    //#endregion
}
