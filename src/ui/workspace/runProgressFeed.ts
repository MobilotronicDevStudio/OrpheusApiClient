import { IdCommon } from '@shared/common/idCommon';
import { IpcChannel } from '@shared/types/ipc';
import type { CollectionRunProgress } from '@shared/types/collectionRunTypes';

type ProgressListener = (channel: string, handler: (event: unknown, progress: CollectionRunProgress) => void) => () => void;

export interface RunProgressFeedOptions {
    /** Subscribes to a main-process channel, returning the unsubscribe. */
    listen: ProgressListener;
}

/**
 * Follows the progress of one run. Every run reports on the same channel, so
 * a run started with an id only hears the events tagged with it, and two runs
 * at once never mix their rows.
 */
export class RunProgressFeed {
    //#region private
    private readonly listen: ProgressListener;
    private unsubscribe: (() => void) | null = null;
    //#endregion

    //#region constructor
    constructor(options: RunProgressFeedOptions) {
        this.listen = options.listen;
    }
    //#endregion

    //#region public
    public get listening(): boolean { return this.unsubscribe !== null; }

    /** Starts following a run, replacing any run followed before; without an id, every event is heard. */
    public start(runId: string | undefined, onProgress: (progress: CollectionRunProgress) => void): void {
        this.stop();
        this.unsubscribe = this.listen(IpcChannel.COLLECTION_RUN_PROGRESS, (_event, progress) => {
            if (runId === undefined || progress.runId === runId) onProgress(progress);
        });
    }

    public stop(): void {
        this.unsubscribe?.();
        this.unsubscribe = null;
    }

    public static newRunId(): string {
        return IdCommon.newId();
    }
    //#endregion
}
