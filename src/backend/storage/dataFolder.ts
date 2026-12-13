import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The app's own data folder: collections, environments, settings and the
 * small application-state files. Folders are created when first used.
 */
export class DataFolder {
    //#region private
    private readonly rootPath: string;

    private static ensure(dir: string): string {
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        return dir;
    }
    //#endregion

    //#region constructor
    constructor(rootPath: string) {
        this.rootPath = rootPath;
    }
    //#endregion

    //#region public
    /**
     * A file name made safe to use: anything but letters, digits, `_ - .`
     * and spaces becomes an underscore.
     */
    public static safeFileName(name: string): string {
        return name.replace(/[^a-zA-Z0-9_\-. ]/g, '_');
    }

    public get root(): string {
        return DataFolder.ensure(this.rootPath);
    }

    public get collections(): string {
        return DataFolder.ensure(path.join(this.root, 'collections'));
    }

    public get environments(): string {
        return DataFolder.ensure(path.join(this.root, 'environments'));
    }

    public file(fileName: string): string {
        return path.join(this.root, fileName);
    }

    /** The file's text, or null when there is none or it can't be read. */
    public read(fileName: string): string | null {
        try {
            const filePath = this.file(fileName);
            if (!existsSync(filePath)) return null;
            return readFileSync(filePath, 'utf-8');
        } catch (error) {
            console.error(`Failed to read ${fileName}:`, error);
            return null;
        }
    }

    /** Writes the file; returns false, after logging, when it can't. */
    public write(fileName: string, content: string): boolean {
        try {
            writeFileSync(this.file(fileName), content, 'utf-8');
            return true;
        } catch (error) {
            console.error(`Failed to write ${fileName}:`, error);
            return false;
        }
    }
    //#endregion
}
