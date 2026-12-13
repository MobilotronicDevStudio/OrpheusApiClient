/**
 * The Command line dialog: the `orpheus` command on the PATH, and the agent
 * guide written into a project the user picks.
 */
import { BrowserWindow, dialog, ipcMain } from 'electron';
import path from 'node:path';
import { IpcChannel } from '../../shared/types/ipc';
import type { AgentGuideWrite, CommandLineStatus } from '../../shared/types/commandLine';
import type { IpcResult } from '../../shared/assistant/assistantSettings';
import { AGENT_GUIDE_FILES, type AgentGuideFile } from '../../shared/common/agentGuide';
import { writeAgentGuide } from '../commandLine/agentGuideFile';
import type { CommandLineInstaller } from '../commandLine/commandLineInstaller';
import { IpcCommon } from './ipcCommon';

export class CommandLineHandlers {
    //#region private
    private readonly installer: CommandLineInstaller;

    /** Writes the guide into a folder the user picks; null when they cancel. */
    private static async writeGuide(window: BrowserWindow | null, files: unknown): Promise<AgentGuideWrite | null> {
        const names = Array.isArray(files) ? files.filter((f): f is AgentGuideFile => AGENT_GUIDE_FILES.includes(f)) : [];
        if (!names.length || names.length !== (files as unknown[]).length) throw new Error('Choose AGENTS.md, CLAUDE.md or both.');
        const options: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'], title: 'Project folder' };
        const choice = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
        const folder = choice.filePaths[0];
        if (choice.canceled || !folder) return null;
        const written: AgentGuideWrite = { folder, files: [] };
        for (const name of [...new Set(names)]) {
            written.files.push({ name, change: writeAgentGuide(path.join(folder, name)) });
        }
        return written;
    }
    //#endregion

    //#region constructor
    constructor(installer: CommandLineInstaller) {
        this.installer = installer;
    }
    //#endregion

    //#region public
    public register(): void {
        ipcMain.handle(IpcChannel.COMMAND_LINE_STATUS, (): Promise<IpcResult<CommandLineStatus>> => IpcCommon.attempt(() => this.installer.status()));
        ipcMain.handle(IpcChannel.COMMAND_LINE_INSTALL, (): Promise<IpcResult<CommandLineStatus>> => IpcCommon.attempt(() => this.installer.install()));
        ipcMain.handle(IpcChannel.COMMAND_LINE_REMOVE, (): Promise<IpcResult<CommandLineStatus>> => IpcCommon.attempt(() => this.installer.remove()));

        // The renderer says which files; the folder is always one the user picks here.
        ipcMain.handle(IpcChannel.COMMAND_LINE_WRITE_GUIDE, (event, files: unknown): Promise<IpcResult<AgentGuideWrite | null>> =>
            IpcCommon.attempt(() => CommandLineHandlers.writeGuide(BrowserWindow.fromWebContents(event.sender), files)),
        );
    }
    //#endregion
}
