import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { DataFolder } from './dataFolder';

/**
 * One file in the app's data folder, for a store that keeps all it has in a
 * single file: settings, keys, the endpoint token.
 */
export class DataFile {
    //#region private
    private readonly folder: DataFolder;
    private readonly name: string;
    private readonly mode: number | undefined;
    //#endregion

    //#region constructor
    /** `mode` sets the file's permissions where the OS honours them (macOS, Linux). */
    constructor(folder: DataFolder, name: string, mode?: number) {
        this.folder = folder;
        this.name = name;
        this.mode = mode;
    }
    //#endregion

    //#region public
    public get path(): string {
        return this.folder.file(this.name);
    }

    /** The file's text, or null when there is no file yet. Throws when it can't be read. */
    public read(): string | null {
        const file = this.path;
        return existsSync(file) ? readFileSync(file, 'utf-8') : null;
    }

    /** Throws when the file can't be written. */
    public write(text: string): void {
        writeFileSync(this.path, text, { encoding: 'utf-8', mode: this.mode });
    }
    //#endregion
}
