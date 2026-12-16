import { dialog, type BrowserWindow, type FileFilter, type OpenDialogOptions } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';

/** Where the last used folder is kept between launches. The app passes a `DataFile`. */
export interface LastFolderFile {
    read(): string | null;
    write(text: string): void;
}

/**
 * The system's file dialogs. Each opens in the folder the user last chose
 * from: Electron would otherwise open every one in Downloads.
 */
export class FileDialogs {
    //#region private
    private readonly file: LastFolderFile;

    /** The folder last chosen from, or undefined when there is none or it is gone. */
    private lastFolder(): string | undefined {
        try {
            const folder = (JSON.parse(this.file.read() ?? '{}') as { folder?: unknown }).folder;
            return typeof folder === 'string' && existsSync(folder) ? folder : undefined;
        } catch (error) {
            console.error('Failed to read the last used folder:', error);
            return undefined;
        }
    }

    private remember(folder: string): void {
        try {
            this.file.write(JSON.stringify({ folder }, null, 2));
        } catch (error) {
            console.error('Failed to save the last used folder:', error);
        }
    }

    /** What a dialog starts from: the last folder, with the suggested file name when there is one. */
    private startingAt(fileName?: string): { defaultPath?: string } {
        const defaultPath = path.join(this.lastFolder() ?? '', fileName ?? '');
        return defaultPath === '.' ? {} : { defaultPath };
    }
    //#endregion

    //#region constructor
    constructor(file: LastFolderFile) {
        this.file = file;
    }
    //#endregion

    //#region public
    public static readonly JSON: FileFilter[] = [{ name: 'JSON', extensions: ['json'] }];

    public static readonly ALL_FILES: FileFilter = { name: 'All Files', extensions: ['*'] };

    /** The file the user picks, or null when they cancel. */
    public async chooseFileToOpen(filters: FileFilter[]): Promise<string | null> {
        const result = await dialog.showOpenDialog({ ...this.startingAt(), properties: ['openFile'], filters });
        if (result.canceled || result.filePaths.length === 0) return null;
        this.remember(path.dirname(result.filePaths[0]));
        return result.filePaths[0];
    }

    /** Where the user wants the file, or null when they cancel. */
    public async chooseFileToSave(filters: FileFilter[], fileName?: string): Promise<string | null> {
        const result = await dialog.showSaveDialog({ ...this.startingAt(fileName), filters });
        if (result.canceled || !result.filePath) return null;
        this.remember(path.dirname(result.filePath));
        return result.filePath;
    }

    /** The folder the user picks, over `window` when there is one, or null when they cancel. */
    public async chooseFolder(title: string, window: BrowserWindow | null): Promise<string | null> {
        const options: OpenDialogOptions = { ...this.startingAt(), properties: ['openDirectory', 'createDirectory'], title };
        const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
        if (result.canceled || result.filePaths.length === 0) return null;
        this.remember(result.filePaths[0]);
        return result.filePaths[0];
    }
    //#endregion
}
