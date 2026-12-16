import { ipcMain, type FileFilter } from 'electron';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'fs';
import path from 'node:path';
import { IpcChannel } from '../../shared/types/ipc';
import { TrustedPaths } from './trustedPaths';
import { DataFolder } from '../storage/dataFolder';
import { FileDialogs } from './fileDialogs';

const REPORT_FILTERS = {
  json: { name: 'JSON Report', extensions: ['json'] },
  html: { name: 'HTML Report', extensions: ['html'] },
  junit: { name: 'JUnit XML Report', extensions: ['xml'] },
};

const EXPORT_FILTERS: Record<string, FileFilter[]> = {
  'postman-yaml': [{ name: 'Postman Collection (YAML)', extensions: ['yaml', 'yml'] }],
  'orpheus-yaml': [{ name: 'Orpheus Collection (YAML)', extensions: ['yaml', 'yml'] }],
  'postman-json': [{ name: 'Postman Collection', extensions: ['json'] }],
};
const ORPHEUS_EXPORT_FILTERS: FileFilter[] = [{ name: 'Orpheus Collection', extensions: ['json'] }];

const ENVIRONMENTS_INDEX = 'environments.json';

/** Collections, environments and the app-state files on disk, and the file dialogs. */
export class FileHandlers {
  //#region private
  private readonly data: DataFolder;
  private readonly dialogs: FileDialogs;
  /** The only paths the renderer may write to or delete by name. */
  private readonly trusted: TrustedPaths;

  /**
   * Handles a channel, logging a failure and answering with a fallback
   * instead of rejecting.
   */
  private handleSafely<A extends unknown[], R, F>(
    channel: IpcChannel,
    failure: string | ((...args: A) => string),
    fallback: F,
    handler: (...args: A) => R | Promise<R>,
  ): void {
    ipcMain.handle(channel, async (_event, ...args: unknown[]) => {
      try {
        return await handler(...(args as A));
      } catch (error) {
        console.error(typeof failure === 'string' ? failure : failure(...(args as A)), error);
        return fallback;
      }
    });
  }

  /** Trusts the paths an index file lists, as read from disk. */
  private approveIndexPaths(paths: unknown): void {
    if (!Array.isArray(paths)) return;
    for (const entry of paths) this.trusted.approve(typeof entry === 'string' ? entry : entry?.filePath);
  }

  private removeTrustedFile(filePath: unknown): boolean {
    if (!this.trusted.isTrusted(filePath)) {
      console.error('Refused to delete a file the app did not create or the user did not choose:', filePath);
      return false;
    }
    if (existsSync(filePath)) unlinkSync(filePath);
    return true;
  }

  /** Reads a file the user picks, with its extension, so the renderer can pick a parser. */
  private async openFileWithExtension(filters: FileFilter[]): Promise<{ content: string; extension: string; fileName: string } | null> {
    const filePath = await this.dialogs.chooseFileToOpen(filters);
    if (!filePath) return null;
    return { content: readFileSync(filePath, 'utf-8'), extension: path.extname(filePath).toLowerCase(), fileName: path.basename(filePath) };
  }

  private async openJsonFile(): Promise<unknown> {
    const filePath = await this.dialogs.chooseFileToOpen(FileDialogs.JSON);
    return filePath ? JSON.parse(readFileSync(filePath, 'utf-8')) : null;
  }

  private async saveWithDialog(filters: FileFilter[], fileName: string, content: string | Buffer): Promise<string | null> {
    const filePath = await this.dialogs.chooseFileToSave(filters, fileName);
    if (!filePath) return null;
    writeFileSync(filePath, content, typeof content === 'string' ? 'utf-8' : undefined);
    return filePath;
  }

  private registerDialogHandlers(): void {
    this.handleSafely(IpcChannel.SAVE_COLLECTION_FILE, 'Failed to save collection file:', null, async (fileName: string, jsonData: string) => {
      const filePath = await this.saveWithDialog(FileDialogs.JSON, fileName, jsonData);
      if (filePath) this.trusted.approve(filePath);
      return filePath;
    });

    this.handleSafely(IpcChannel.LOAD_COLLECTION_FILE, 'Failed to load collection file:', null, () => this.openJsonFile());
    this.handleSafely(IpcChannel.LOAD_JSON_FILE, 'Failed to load JSON file:', null, () => this.openJsonFile());

    // Writes to a path the user chose earlier, or asks for one now.
    this.handleSafely(IpcChannel.SAVE_JSON_FILE, 'Failed to save JSON file:', { success: false }, async (data: unknown, filePath?: string) => {
      if (filePath && !this.trusted.isTrusted(filePath)) {
        console.error('Refused to write to a path the user did not choose:', filePath);
        return { success: false };
      }
      const targetPath = filePath || await this.dialogs.chooseFileToSave(FileDialogs.JSON);
      if (!targetPath) return { success: false };
      this.trusted.approve(targetPath);
      writeFileSync(targetPath, JSON.stringify(data, null, 2), 'utf-8');
      return { success: true, filePath: targetPath };
    });

    this.handleSafely(IpcChannel.CHOOSE_SAVE_PATH, 'Failed to choose save path:', { success: false }, async () => {
      const filePath = await this.dialogs.chooseFileToSave(FileDialogs.JSON);
      if (!filePath) return { success: false };
      this.trusted.approve(filePath);
      return { success: true, filePath };
    });
  }

  private registerCollectionHandlers(): void {
    // `fileStem` must be the collection's stable id, not its display name:
    // naming files after the name let two same-named collections overwrite
    // each other and orphaned the file whenever a collection was renamed.
    this.handleSafely(IpcChannel.SAVE_COLLECTION_TO_DISK, 'Failed to save collection to disk:', null, (fileStem: string, jsonData: string) => {
      const filePath = path.join(this.data.collections, DataFolder.safeFileName(fileStem) + '.json');
      writeFileSync(filePath, jsonData, 'utf-8');
      return filePath;
    });

    this.handleSafely(IpcChannel.REMOVE_COLLECTION_FROM_DISK, 'Failed to remove collection file:', false, file => this.removeTrustedFile(file));

    this.handleSafely(IpcChannel.SAVE_COLLECTIONS_INDEX, 'Failed to save collections index:', false, (jsonData: string) => {
      writeFileSync(this.data.file('collections.json'), jsonData, 'utf-8');
      return true;
    });

    this.handleSafely(IpcChannel.LOAD_COLLECTIONS_INDEX, 'Failed to load collections index:', null, () => {
      const indexPath = this.data.file('collections.json');
      if (!existsSync(indexPath)) return null;
      const content = readFileSync(indexPath, 'utf-8');
      try {
        this.approveIndexPaths(JSON.parse(content));
      } catch {
        // The renderer reports an unreadable index.
      }
      return content;
    });

    this.handleSafely(IpcChannel.LOAD_COLLECTION_BY_PATH, (filePath: string) => `Failed to load collection from ${filePath}:`, null, (filePath: string) =>
      existsSync(filePath) ? readFileSync(filePath, 'utf-8') : null,
    );
  }

  private registerEnvironmentHandlers(): void {
    ipcMain.handle(IpcChannel.GET_ENVIRONMENTS_INDEX, async () => {
      const indexPath = this.data.file(ENVIRONMENTS_INDEX);
      if (!existsSync(indexPath)) return { paths: [], selectedId: null };
      try {
        const data = JSON.parse(readFileSync(indexPath, 'utf-8'));
        // An index written before collections picked environments is a bare list.
        if (Array.isArray(data)) {
          this.approveIndexPaths(data);
          return { paths: data, selectedId: null };
        }
        this.approveIndexPaths(data?.paths);
        return data;
      } catch (error) {
        console.error('Failed to read environments index:', error);
        return { paths: [], selectedId: null };
      }
    });

    ipcMain.handle(IpcChannel.SAVE_ENVIRONMENTS_INDEX, async (_event, indexData: { paths: string[], selectedId: string | null, byCollection?: Record<string, string | null> }) => {
      const indexPath = this.data.file(ENVIRONMENTS_INDEX);
      try {
        writeFileSync(indexPath, JSON.stringify(indexData, null, 2), 'utf-8');
        return true;
      } catch (error) {
        console.error('Failed to save environments index:', error);
        return false;
      }
    });

    this.handleSafely(IpcChannel.LOAD_ENVIRONMENT_FROM_PATH, (filePath: string) => `Failed to load environment from ${filePath}:`, null, (filePath: string) => {
      if (!existsSync(filePath)) return null;
      return { ...JSON.parse(readFileSync(filePath, 'utf-8')), Path: filePath };
    });

    this.handleSafely(IpcChannel.SAVE_ENVIRONMENT_TO_DISK, 'Failed to save environment to disk:', null, (environmentName: string, jsonData: string) => {
      const filePath = path.join(this.data.environments, DataFolder.safeFileName(environmentName) + '.json');
      writeFileSync(filePath, jsonData, 'utf-8');
      return filePath;
    });

    this.handleSafely(IpcChannel.REMOVE_ENVIRONMENT_FROM_DISK, 'Failed to remove environment file:', false, file => this.removeTrustedFile(file));
  }

  /**
   * Globals, the cookie jar and the restored session. All three are single
   * small files in the data folder rather than user-chosen paths: they are
   * application state, not documents.
   */
  private registerAppStateHandlers(): void {
    const files: [IpcChannel, IpcChannel, string][] = [
      [IpcChannel.LOAD_GLOBALS, IpcChannel.SAVE_GLOBALS, 'globals.json'],
      [IpcChannel.LOAD_COOKIES, IpcChannel.SAVE_COOKIES, 'cookies.json'],
      [IpcChannel.LOAD_SESSION, IpcChannel.SAVE_SESSION, 'session.json'],
    ];
    for (const [load, save, fileName] of files) {
      ipcMain.handle(load, async () => this.data.read(fileName));
      ipcMain.handle(save, async (_event, jsonData: string) => this.data.write(fileName, jsonData));
    }
  }

  private registerRunHandlers(): void {
    this.handleSafely(IpcChannel.OPEN_DATA_FILE, 'Failed to open data file:', null, () =>
      this.openFileWithExtension([{ name: 'Data files', extensions: ['csv', 'json'] }, FileDialogs.ALL_FILES]),
    );

    this.handleSafely(IpcChannel.EXPORT_RUN_REPORT, 'Failed to export run report:', null, (fileName: string, content: string, format: 'json' | 'html' | 'junit') =>
      this.saveWithDialog([REPORT_FILTERS[format] ?? REPORT_FILTERS.json], fileName, content),
    );
  }

  private registerImportExportHandlers(): void {
    this.handleSafely(IpcChannel.OPEN_IMPORT_FILE, 'Failed to open import file:', null, (format: string) => {
      const types = format === 'openapi' || format === 'postman'
        ? { name: 'JSON / YAML', extensions: ['json', 'yaml', 'yml'] }
        : { name: 'JSON', extensions: ['json'] };
      return this.openFileWithExtension([types, FileDialogs.ALL_FILES]);
    });

    this.handleSafely(IpcChannel.EXPORT_COLLECTION_FILE, 'Failed to export collection file:', null, (fileName: string, content: string, format: string) =>
      this.saveWithDialog(EXPORT_FILTERS[format] ?? ORPHEUS_EXPORT_FILTERS, fileName, content),
    );

    // A body the response viewer holds as base64 is written as raw bytes.
    this.handleSafely(IpcChannel.SAVE_RESPONSE_BODY, 'Failed to save response body:', null, (fileName: string, content: string, isBase64: boolean) =>
      this.saveWithDialog([FileDialogs.ALL_FILES], fileName, isBase64 ? Buffer.from(content, 'base64') : content),
    );
  }
  //#endregion

  //#region constructor
  constructor(data: DataFolder, dialogs: FileDialogs) {
    this.data = data;
    this.dialogs = dialogs;
    this.trusted = new TrustedPaths(() => data.root);
  }
  //#endregion

  //#region public
  public register(): void {
    this.registerDialogHandlers();
    this.registerCollectionHandlers();
    this.registerEnvironmentHandlers();
    this.registerAppStateHandlers();
    this.registerRunHandlers();
    this.registerImportExportHandlers();
  }
  //#endregion
}
