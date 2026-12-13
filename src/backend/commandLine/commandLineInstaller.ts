/**
 * Puts an `orpheus` command on the PATH that runs this app's command line,
 * so a terminal or a coding agent can use Orpheus without a separate
 * download.
 *
 * The command is a small script that starts the app's own executable as
 * plain Node (ELECTRON_RUN_AS_NODE) on the command line's bundle, which the
 * app ships in its resources. Updating the app updates the command. On
 * Windows the scripts go in a folder of their own, which is added to the
 * user's PATH; elsewhere the script goes in ~/.local/bin.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { CommandLineStatus, CommandLineUnavailable } from '../../shared/types/commandLine';
import type { UserPath } from './userPath';

/** Where the app is and how it was started: Electron's `app` and `process`, as data. */
export interface AppLocation {
    platform: NodeJS.Platform;
    execPath: string;
    resourcesPath: string;
    isPackaged: boolean;
    /** The app's own folder; in development, the repository. */
    appPath: string;
    env: NodeJS.ProcessEnv;
    home: string;
}

interface CommandFile {
    name: string;
    content: string;
}

/** In every script Orpheus writes, so it never touches one it didn't. */
const MARKER = 'Written by Orpheus API';
const ABOUT = `${MARKER}: runs the app's command line. To change or remove it, open Orpheus API and choose Command line.`;
const MOVED = "orpheus: Orpheus API has moved or was removed. Open it and choose Command line to install the command again.";

/** A value for a POSIX shell, in single quotes. */
const shellQuoted = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

export class CommandLineInstaller {
    //#region private
    private get windows(): boolean {
        return this.app.platform === 'win32';
    }

    /** The command line's bundle: in the app's resources, or in development, what `pnpm build:cli` made. */
    private get script(): string {
        return this.app.isPackaged
            ? path.join(this.app.resourcesPath, 'cli', 'orpheus.cjs')
            : path.join(this.app.appPath, 'dist-cli', 'orpheus.cjs');
    }

    private unavailable(): CommandLineUnavailable | undefined {
        const { platform, env, execPath } = this.app;
        if (platform === 'win32' && env.PORTABLE_EXECUTABLE_FILE) return 'portable';
        if (platform === 'linux' && env.APPIMAGE) return 'appImage';
        if (platform === 'darwin' && (execPath.startsWith('/Volumes/') || execPath.includes('/AppTranslocation/'))) return 'notInstalled';
        if (!fs.existsSync(this.script)) return 'notBuilt';
        return undefined;
    }

    /**
     * For cmd.exe. The script is read in the console's code page, not UTF-8, so
     * a path under %LOCALAPPDATA% is written relative to it (cmd expands it
     * correctly whatever the user's name). Any other non-ASCII path needs the
     * code page switched to UTF-8 while the script runs, and back after.
     */
    private cmdFile(): string {
        const localAppData = this.app.env.LOCALAPPDATA ?? '';
        // Either separator after the folder, so a path written with / counts too.
        const underLocalAppData = (file: string) =>
            !!localAppData && file.toLowerCase().startsWith(localAppData.toLowerCase()) && /^[\\/]/.test(file.slice(localAppData.length));
        // A literal % in a batch file is written %%.
        const written = (file: string) =>
            underLocalAppData(file)
                ? `%LOCALAPPDATA%${file.slice(localAppData.length).replace(/%/g, '%%')}`
                : file.replace(/%/g, '%%');
        const app = written(this.app.execPath);
        const script = written(this.script);
        // eslint-disable-next-line no-control-regex
        const utf8 = /[^\x00-\x7f]/.test(app + script);
        const lines = [
            '@echo off',
            `rem ${ABOUT}`,
            'setlocal',
            ...(utf8 ? [
                'for /f "tokens=2 delims=:." %%c in (\'chcp\') do set "ORPHEUS_CODE_PAGE=%%c"',
                'chcp 65001 >nul',
            ] : []),
            `set "ORPHEUS_APP=${app}"`,
            'if exist "%ORPHEUS_APP%" goto run',
            `echo ${MOVED} 1>&2`,
            ...(utf8 ? ['chcp %ORPHEUS_CODE_PAGE% >nul'] : []),
            'exit /b 2',
            ':run',
            'set ELECTRON_RUN_AS_NODE=1',
            `"%ORPHEUS_APP%" "${script}" %*`,
            'set "ORPHEUS_EXIT=%ERRORLEVEL%"',
            ...(utf8 ? ['chcp %ORPHEUS_CODE_PAGE% >nul'] : []),
            'exit /b %ORPHEUS_EXIT%',
        ];
        return `${lines.join('\r\n')}\r\n`;
    }

    /** For a POSIX shell: macOS, Linux, and Git Bash on Windows (with /c/... paths). */
    private shFile(): string {
        const app = this.windows ? CommandLineInstaller.msysPath(this.app.execPath) : this.app.execPath;
        const script = this.windows ? this.script.replace(/\\/g, '/') : this.script;
        const test = this.windows ? '-f' : '-x';
        return [
            '#!/bin/sh',
            `# ${ABOUT}`,
            `app=${shellQuoted(app)}`,
            `if [ ! ${test} "$app" ]; then`,
            `  echo ${shellQuoted(MOVED)} >&2`,
            '  exit 2',
            'fi',
            `ELECTRON_RUN_AS_NODE=1 exec "$app" ${shellQuoted(script)} "$@"`,
            '',
        ].join('\n');
    }

    private files(): CommandFile[] {
        return this.windows
            ? [{ name: 'orpheus.cmd', content: this.cmdFile() }, { name: 'orpheus', content: this.shFile() }]
            : [{ name: 'orpheus', content: this.shFile() }];
    }

    private names(): string[] {
        return this.windows ? ['orpheus.cmd', 'orpheus'] : ['orpheus'];
    }

    private read(name: string): string | undefined {
        try {
            return fs.readFileSync(path.join(this.folder, name), 'utf8');
        } catch {
            return undefined;
        }
    }

    private write(): void {
        fs.mkdirSync(this.folder, { recursive: true });
        for (const file of this.files()) {
            const target = path.join(this.folder, file.name);
            fs.writeFileSync(target, file.content, { encoding: 'utf8', mode: 0o755 });
            fs.chmodSync(target, 0o755);
        }
    }
    //#endregion

    //#region constructor
    constructor(private readonly app: AppLocation, private readonly userPath: UserPath) {}
    //#endregion

    //#region public
    /** C:\Users\x → /c/Users/x, as Git Bash writes paths. */
    public static msysPath(file: string): string {
        const match = /^([A-Za-z]):[\\/](.*)$/.exec(file);
        return match ? `/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}` : file.replace(/\\/g, '/');
    }

    public get folder(): string {
        const { env, home } = this.app;
        return this.windows
            ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Orpheus API', 'bin')
            : path.join(home, '.local', 'bin');
    }

    public async status(): Promise<CommandLineStatus> {
        const unavailable = this.unavailable();
        const contents = this.names().map(name => ({ name, content: this.read(name) }));
        const ours = contents.filter(file => file.content?.includes(MARKER));
        const foreign = contents.find(file => file.content !== undefined && !file.content.includes(MARKER));
        const installed = ours.length === contents.length;
        const expected = unavailable ? [] : this.files();
        const current = installed && !unavailable && expected.every(file => this.read(file.name) === file.content);
        return {
            ...(unavailable ? { unavailable } : {}),
            folder: this.folder,
            installed,
            current,
            onPath: await this.userPath.has(this.folder).catch(() => false),
            managesPath: this.userPath.managed,
            ...(foreign ? { blockedBy: path.join(this.folder, foreign.name) } : {}),
        };
    }

    public async install(): Promise<CommandLineStatus> {
        const before = await this.status();
        if (before.unavailable) throw new Error(`This copy of Orpheus API can't provide the command (${before.unavailable}).`);
        if (before.blockedBy) throw new Error(`${before.blockedBy} is already there and wasn't written by Orpheus API. Move or remove it first.`);
        this.write();
        if (this.userPath.managed) await this.userPath.add(this.folder);
        return this.status();
    }

    /** Removes the command, and on Windows its folder from the PATH. Files Orpheus didn't write stay. */
    public async remove(): Promise<CommandLineStatus> {
        for (const name of this.names()) {
            if (this.read(name)?.includes(MARKER)) fs.rmSync(path.join(this.folder, name), { force: true });
        }
        if (this.userPath.managed) {
            await this.userPath.remove(this.folder);
            // The folder is Orpheus's own on Windows; ~/.local/bin elsewhere is shared and stays.
            try {
                fs.rmdirSync(this.folder);
            } catch {
                // Not empty, or already gone.
            }
        }
        return this.status();
    }

    /**
     * Rewrites an installed command whose app is no longer there, as after
     * the app moved. One that runs another copy still there (say, a
     * development build next to the installed app) is left alone: which copy
     * the command runs is the user's choice. Run at start-up; returns whether
     * it rewrote the command.
     */
    public async refresh(): Promise<boolean> {
        const status = await this.status();
        if (status.unavailable || !status.installed || status.current) return false;
        const target = this.target();
        if (target && fs.existsSync(target)) return false;
        this.write();
        return true;
    }

    /** The app the installed command runs, from its shell script; undefined when there's none. */
    public target(): string | undefined {
        const line = this.read('orpheus')?.split('\n').find(l => l.startsWith('app='));
        if (!line) return undefined;
        const quoted = line.slice('app='.length);
        if (!quoted.startsWith("'") || !quoted.endsWith("'")) return undefined;
        const app = quoted.slice(1, -1).replace(/'\\''/g, "'");
        const drive = /^\/([a-z])\/(.*)$/.exec(app);
        return this.windows && drive ? `${drive[1].toUpperCase()}:\\${drive[2].replace(/\//g, '\\')}` : app;
    }
    //#endregion
}
