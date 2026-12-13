export interface RequestPacerOptions {
    delayMs: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
}

/** Spaces out the requests of a run by its delay. */
export class RequestPacer {
    //#region private
    private readonly delayMs: number;
    private readonly sleep: (ms: number) => Promise<void>;
    private readonly now: () => number;
    private sent = false;
    private nextStart = 0;
    //#endregion

    //#region constructor
    constructor(options: RequestPacerOptions) {
        this.delayMs = Math.max(0, options.delayMs);
        this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
        this.now = options.now ?? (() => performance.now());
    }
    //#endregion

    //#region public
    /** For serial runs: waits the delay before every send but the first. */
    public async beforeSend(): Promise<void> {
        if (this.sent && this.delayMs > 0) await this.sleep(this.delayMs);
        this.sent = true;
    }

    /**
     * For parallel runs: waits for the next free start time, so no two
     * requests start less than the delay apart, whatever order they wake in.
     */
    public async beforeStart(): Promise<void> {
        if (this.delayMs <= 0) return;
        const now = this.now();
        const at = Math.max(now, this.nextStart);
        this.nextStart = at + this.delayMs;
        if (at > now) await this.sleep(at - now);
    }
    //#endregion
}
