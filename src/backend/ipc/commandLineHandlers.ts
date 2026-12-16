/**
 * The Command line dialog: the `orpheus` command on the PATH, and the agent
 * guide written into a project the user picks.
 */
import { BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { IpcChannel } from '../../shared/types/ipc';
import type { AgentGuideWrite, CommandLineStatus } from '../../shared/types/commandLine';
import type { IpcResult } from '../../shared/assistant/assistantSettings';
import { AGENT_GUIDE_FILES, type AgentGuideFile } from '../../shared/common/agentGuide';
import { writeAgentGuide } from '../commandLine/agentGuideFile';
import type { CommandLineInstaller } from '../commandLine/commandLineInstaller';
import type { FileDialogs } from './fileDialogs';
import { IpcCommon } from './ipcCommon';

export class CommandLineHandlers {
    //#region private
    private readonly installer: CommandLineInstaller;
    private readonly dialogs: FileDialogs;

    /** Writes the guide into a folder the user picks; null when they cancel. */
    private async writeGuide(window: BrowserWindow | null, files: unknown): Promise<AgentGuideWrite | null> {
        const names = Array.isArray(files) ? files.filter((f): f is AgentGuideFile => AGENT_GUIDE_FILES.includes(f)) : [];
        if (!names.length || names.length !== (files as unknown[]).length) throw new Error('Choose AGENTS.md, CLAUDE.md or both.');
        const folder = await this.dialogs.chooseFolder('Project folder', window);
        if (!folder) return null;
        const written: AgentGuideWrite = { folder, files: [] };
        for (const name of [...new Set(names)]) {
            written.files.push({ name, change: writeAgentGuide(path.join(folder, name)) });
        }
        return written;
    }
    //#endregion

    //#region constructor
    constructor(installer: CommandLineInstaller, dialogs: FileDialogs) {
        this.installer = installer;
        this.dialogs = dialogs;
    }
    //#endregion

    //#region public
    public register(): void {
        ipcMain.handle(IpcChannel.COMMAND_LINE_STATUS, (): Promise<IpcResult<CommandLineStatus>> => IpcCommon.attempt(() => this.installer.status()));
        ipcMain.handle(IpcChannel.COMMAND_LINE_INSTALL, (): Promise<IpcResult<CommandLineStatus>> => IpcCommon.attempt(() => this.installer.install()));
        ipcMain.handle(IpcChannel.COMMAND_LINE_REMOVE, (): Promise<IpcResult<CommandLineStatus>> => IpcCommon.attempt(() => this.installer.remove()));

        // The renderer says which files; the folder is always one the user picks here.
        ipcMain.handle(IpcChannel.COMMAND_LINE_WRITE_GUIDE, (event, files: unknown): Promise<IpcResult<AgentGuideWrite | null>> =>
            IpcCommon.attempt(() => this.writeGuide(BrowserWindow.fromWebContents(event.sender), files)),
        );
    }
    //#endregion
}
