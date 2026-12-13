import { dialog, type FileFilter } from 'electron';

export class DialogCommon {
    //#region public
    public static readonly JSON: FileFilter[] = [{ name: 'JSON', extensions: ['json'] }];

    public static readonly ALL_FILES: FileFilter = { name: 'All Files', extensions: ['*'] };

    public static async chooseFileToOpen(filters: FileFilter[]): Promise<string | null> {
        const result = await dialog.showOpenDialog({ properties: ['openFile'], filters });
        if (result.canceled || result.filePaths.length === 0) return null;
        return result.filePaths[0];
    }

    public static async chooseFileToSave(filters: FileFilter[], defaultPath?: string): Promise<string | null> {
        const result = await dialog.showSaveDialog(defaultPath === undefined ? { filters } : { defaultPath, filters });
        if (result.canceled || !result.filePath) return null;
        return result.filePath;
    }
    //#endregion
}
