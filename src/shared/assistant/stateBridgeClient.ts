/**
 * The main-process half of the state bridge: sends an operation to the
 * renderer and waits for its answer.
 */

import type { BridgeOpName, BridgeOps, BridgeRequestMessage, BridgeResponseMessage } from './stateBridgeProtocol';

export const DEFAULT_BRIDGE_TIMEOUT_MS = 10_000;

/**
 * Deadline for calls that wait on a person or the network (an approval
 * prompt, a run), which take far longer than a state query.
 */
export const LONG_BRIDGE_TIMEOUT_MS = 10 * 60_000;

export interface BridgeCallOptions {
    timeoutMs?: number;
}

/**
 * The part of {@link StateBridgeClient} the MCP server depends on, so tests
 * can supply an in-memory implementation.
 */
export interface BridgeCaller {
    call<K extends BridgeOpName>(op: K, args: BridgeOps[K]['args'], options?: BridgeCallOptions): Promise<BridgeOps[K]['result']>;
}

/**
 * Issues bridge calls and matches the renderer's answers to them.
 *
 * Transport-agnostic: the caller supplies `send` and feeds responses into
 * {@link handleResponse}.
 */
export class StateBridgeClient implements BridgeCaller {
    //#region private
    private nextId = 1;
    private readonly pending = new Map<number, {
        resolve: (value: unknown) => void;
        reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout>;
    }>();
    //#endregion

    //#region constructor
    constructor(
        private readonly send: (message: BridgeRequestMessage) => void,
        private readonly timeoutMs: number = DEFAULT_BRIDGE_TIMEOUT_MS,
    ) {}
    //#endregion

    //#region public
    get pendingCount(): number {
        return this.pending.size;
    }

    /**
     * Calls a bridge operation.
     *
     * @throws When the renderer reports an error, cannot be reached, or does
     * not answer in time.
     */
    call<K extends BridgeOpName>(
        op: K,
        args: BridgeOps[K]['args'],
        options: BridgeCallOptions = {},
    ): Promise<BridgeOps[K]['result']> {
        const id = this.nextId++;
        const timeoutMs = options.timeoutMs ?? this.timeoutMs;

        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`Assistant bridge call "${op}" timed out after ${timeoutMs} ms.`));
            }, timeoutMs);

            this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });

            try {
                this.send({ id, op, args });
            } catch (error) {
                clearTimeout(timer);
                this.pending.delete(id);
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }

    /**
     * Settles the call a response belongs to. Responses for unknown or
     * already-settled ids (a late answer after a timeout) are ignored.
     */
    handleResponse(message: BridgeResponseMessage): void {
        const entry = this.pending.get(message.id);
        if (!entry) return;

        this.pending.delete(message.id);
        clearTimeout(entry.timer);

        if (message.ok) entry.resolve(message.result);
        else entry.reject(new Error(message.error));
    }

    dispose(reason = 'The assistant bridge was closed.'): void {
        for (const [id, entry] of this.pending) {
            clearTimeout(entry.timer);
            entry.reject(new Error(reason));
            this.pending.delete(id);
        }
    }
    //#endregion
}
