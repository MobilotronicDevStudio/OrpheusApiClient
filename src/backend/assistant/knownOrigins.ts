/**
 * Origins the user has sent requests to, or approved for the assistant.
 *
 * The egress guard lets assistant-influenced requests reach these without
 * asking. Only origins are stored (scheme, host, port), never paths or
 * values, in `assistant-known-origins.json` next to the other settings.
 */
import { originOf } from '../../shared/assistant/egressGuard';
import type { DataFile } from '../storage/dataFile';

/** Plenty for real use; keeps a runaway caller from growing the file forever. */
const MAX_ORIGINS = 5_000;

export class KnownOrigins {
    //#region private
    private readonly file: DataFile;
    private loaded: Set<string> | null = null;

    /** The origins, read from the file the first time they're needed. */
    private get origins(): Set<string> {
        if (this.loaded) return this.loaded;
        try {
            const text = this.file.read();
            const parsed = text ? JSON.parse(text) : [];
            this.loaded = new Set(Array.isArray(parsed) ? parsed.filter((o): o is string => typeof o === 'string') : []);
        } catch (error) {
            console.error('Failed to read known origins:', error);
            this.loaded = new Set();
        }
        return this.loaded;
    }
    //#endregion

    //#region constructor
    constructor(file: DataFile) {
        this.file = file;
    }
    //#endregion

    //#region public
    public list(): string[] {
        return [...this.origins];
    }

    /** Records origins and returns them all. Anything that isn't an http(s) origin is ignored. */
    public add(candidates: unknown): string[] {
        const origins = this.origins;
        const before = origins.size;
        for (const candidate of Array.isArray(candidates) ? candidates : []) {
            if (typeof candidate !== 'string') continue;
            const origin = originOf(candidate);
            if (origin && origins.size < MAX_ORIGINS) origins.add(origin);
        }
        if (origins.size !== before) {
            try {
                this.file.write(JSON.stringify([...origins].sort(), null, 2));
            } catch (error) {
                console.error('Failed to save known origins:', error);
            }
        }
        return [...origins];
    }
    //#endregion
}
