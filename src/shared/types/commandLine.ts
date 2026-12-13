/**
 * The `orpheus` command the app puts on the PATH, and the agent guide it
 * writes into projects: what the renderer and the main process exchange.
 */
import type { AgentGuideChange, AgentGuideFile } from '../common/agentGuide';

/**
 * Why this copy of the app can't provide the command:
 * - portable: the Windows portable app unpacks itself to a new folder each time it starts.
 * - appImage: an AppImage is only mounted while it runs.
 * - notInstalled: a macOS app run from its disk image, or from where it was downloaded,
 *   before being moved to Applications.
 * - notBuilt: a development build, before `pnpm build:cli`.
 */
export type CommandLineUnavailable = 'portable' | 'appImage' | 'notInstalled' | 'notBuilt';

export interface CommandLineStatus {
    unavailable?: CommandLineUnavailable;
    /** The folder the command goes in. */
    folder: string;
    /** The command, as written by Orpheus, is in that folder. */
    installed: boolean;
    /** It runs this copy of the app. False when it was written by a copy since moved or removed. */
    current: boolean;
    /** That folder is on the PATH new terminals get. */
    onPath: boolean;
    /** Windows: Orpheus adds the folder to the PATH itself. Elsewhere the user does. */
    managesPath: boolean;
    /** A file named like the command is in that folder, but Orpheus didn't write it. */
    blockedBy?: string;
}

export interface AgentGuideWrite {
    folder: string;
    files: { name: AgentGuideFile; change: AgentGuideChange }[];
}
