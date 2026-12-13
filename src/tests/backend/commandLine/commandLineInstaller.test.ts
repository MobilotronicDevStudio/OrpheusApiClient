/**
 * The orpheus command the app installs: the scripts it writes, the PATH, and
 * on this machine, that the script really runs the command line with the
 * arguments and exit code intact. Node stands in for the app's executable.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandLineInstaller, type AppLocation } from '@/backend/commandLine/commandLineInstaller';
import type { UserPath } from '@/backend/commandLine/userPath';

class FakePath implements UserPath {
    readonly folders = new Set<string>();
    constructor(readonly managed: boolean) {}
    async has(folder: string) { return this.folders.has(folder); }
    async add(folder: string) { this.folders.add(folder); }
    async remove(folder: string) { this.folders.delete(folder); }
}

/** Prints what it was started with; exits with FAKE_EXIT. */
const FAKE_CLI = `console.log(JSON.stringify({ args: process.argv.slice(2), asNode: process.env.ELECTRON_RUN_AS_NODE }));
process.exitCode = Number(process.env.FAKE_EXIT || 0);
`;

let root: string;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'orpheus-command-'));
});

afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

/** An installed app (by default where the Windows installer puts it), with its command line bundle; LOCALAPPDATA and home in `root`. */
function location(platform: NodeJS.Platform, options: { appFolder?: string; execPath?: string; env?: NodeJS.ProcessEnv; bundle?: boolean } = {}): AppLocation {
    const appFolder = options.appFolder ?? path.join(root, 'Local', 'Programs', 'orpheus-api');
    const resourcesPath = path.join(appFolder, 'resources');
    if (options.bundle !== false) {
        fs.mkdirSync(path.join(resourcesPath, 'cli'), { recursive: true });
        fs.writeFileSync(path.join(resourcesPath, 'cli', 'orpheus.cjs'), FAKE_CLI);
    }
    return {
        platform,
        execPath: options.execPath ?? path.join(appFolder, platform === 'win32' ? 'Orpheus API.exe' : 'orpheus-api'),
        resourcesPath,
        isPackaged: true,
        appPath: path.join(resourcesPath, 'app.asar'),
        env: { LOCALAPPDATA: path.join(root, 'Local'), ...options.env },
        home: path.join(root, 'home'),
    };
}

const windowsFolder = () => path.join(root, 'Local', 'Orpheus API', 'bin');

describe('CommandLineInstaller on Windows', () => {
    it('writes a script for cmd and PowerShell, and one for Git Bash, and adds their folder to the PATH', async () => {
        const userPath = new FakePath(true);
        const installer = new CommandLineInstaller(location('win32'), userPath);
        expect(await installer.status()).toMatchObject({ installed: false, onPath: false, managesPath: true, folder: windowsFolder() });

        const status = await installer.install();
        expect(status).toMatchObject({ installed: true, current: true, onPath: true });
        expect(status.unavailable).toBeUndefined();
        expect(userPath.folders).toEqual(new Set([windowsFolder()]));

        const cmd = fs.readFileSync(path.join(windowsFolder(), 'orpheus.cmd'), 'utf8');
        // Under %LOCALAPPDATA%, written relative to it: cmd reads the script in the console's code page.
        // Paths use this computer's separator, so the test runs on any system.
        const local = (...parts: string[]) => ['%LOCALAPPDATA%', ...parts].join(path.sep);
        expect(cmd).toContain(`set "ORPHEUS_APP=${local('Programs', 'orpheus-api', 'Orpheus API.exe')}"`);
        expect(cmd).toContain(`"%ORPHEUS_APP%" "${local('Programs', 'orpheus-api', 'resources', 'cli', 'orpheus.cjs')}" %*`);
        expect(cmd).not.toContain('chcp');
        expect(cmd).toContain('\r\n');

        const sh = fs.readFileSync(path.join(windowsFolder(), 'orpheus'), 'utf8');
        expect(sh).toContain(`app='${CommandLineInstaller.msysPath(path.join(root, 'Local', 'Programs', 'orpheus-api', 'Orpheus API.exe'))}'`);
        expect(sh).toContain(`'${path.join(root, 'Local', 'Programs', 'orpheus-api', 'resources', 'cli', 'orpheus.cjs').replace(/\\/g, '/')}' "$@"`);
        expect(sh).not.toContain('\r');
    });

    it('switches cmd to UTF-8 only for a path outside %LOCALAPPDATA% that needs it, and escapes %', async () => {
        const installer = new CommandLineInstaller(location('win32', { appFolder: path.join(root, 'Εφαρμογές 100%', 'Orpheus') }), new FakePath(true));
        await installer.install();
        const cmd = fs.readFileSync(path.join(windowsFolder(), 'orpheus.cmd'), 'utf8');
        expect(cmd).toContain('chcp 65001 >nul');
        expect(cmd).toContain('Εφαρμογές 100%%');
        expect(cmd.match(/chcp %ORPHEUS_CODE_PAGE% >nul/g)).toHaveLength(2);
    });

    it('takes the command away again, with its folder and its PATH entry', async () => {
        const userPath = new FakePath(true);
        const installer = new CommandLineInstaller(location('win32'), userPath);
        await installer.install();
        expect(await installer.remove()).toMatchObject({ installed: false, onPath: false });
        expect(fs.existsSync(windowsFolder())).toBe(false);
        expect(userPath.folders.size).toBe(0);
    });

    it("can't install from the portable app", async () => {
        const installer = new CommandLineInstaller(location('win32', { env: { PORTABLE_EXECUTABLE_FILE: 'C:\\x.exe' } }), new FakePath(true));
        expect((await installer.status()).unavailable).toBe('portable');
        await expect(installer.install()).rejects.toThrow(/portable/);
        expect(fs.existsSync(windowsFolder())).toBe(false);
    });

    it.runIf(process.platform === 'win32')('runs the command line through cmd, with the arguments and exit code intact', async () => {
        // A user name with Greek letters: under %LOCALAPPDATA%, and somewhere else, where cmd needs UTF-8.
        for (const [local, appFolder] of [
            [path.join(root, 'Χρήστης', 'Local'), path.join(root, 'Χρήστης', 'Local', 'Programs', 'orpheus-api')],
            [path.join(root, 'Local'), path.join(root, 'Εφαρμογές', 'Orpheus API')],
        ]) {
            const app = location('win32', { appFolder, execPath: process.execPath, env: { LOCALAPPDATA: local } });
            const installer = new CommandLineInstaller(app, new FakePath(true));
            await installer.install();
            const cmd = path.join(installer.folder, 'orpheus.cmd');
            const args = ['send', 'a b.json', 'Ελληνικά/Αίτημα', '--env-var', 'x=1&2', '--json'];
            const quoted = args.map(arg => `"${arg}"`).join(' ');
            const run = spawnSync('cmd.exe', ['/d', '/s', '/c', `""${cmd}" ${quoted}"`], {
                windowsVerbatimArguments: true,
                encoding: 'utf8',
                env: { ...process.env, LOCALAPPDATA: local, FAKE_EXIT: '3' },
            });
            expect(run.status, run.stderr).toBe(3);
            expect(JSON.parse(run.stdout)).toEqual({ args, asNode: '1' });
            fs.rmSync(installer.folder, { recursive: true });
        }
    });
});

describe('CommandLineInstaller on macOS and Linux', () => {
    const binFolder = () => path.join(root, 'home', '.local', 'bin');

    it('writes one executable script to ~/.local/bin and leaves the PATH to the user', async () => {
        const userPath = new FakePath(false);
        const installer = new CommandLineInstaller(location('linux'), userPath);
        expect(await installer.install()).toMatchObject({ installed: true, current: true, managesPath: false, onPath: false });
        expect(fs.readdirSync(binFolder())).toEqual(['orpheus']);
        if (process.platform !== 'win32') expect(fs.statSync(path.join(binFolder(), 'orpheus')).mode & 0o111).toBeTruthy();
        expect(userPath.folders.size).toBe(0);

        await installer.remove();
        // ~/.local/bin is shared: only the script goes.
        expect(fs.readdirSync(binFolder())).toEqual([]);
    });

    it("won't replace an orpheus it didn't write, such as the downloaded command-line tool", async () => {
        fs.mkdirSync(binFolder(), { recursive: true });
        fs.writeFileSync(path.join(binFolder(), 'orpheus'), 'a binary');
        const installer = new CommandLineInstaller(location('darwin'), new FakePath(false));
        expect((await installer.status()).blockedBy).toBe(path.join(binFolder(), 'orpheus'));
        await expect(installer.install()).rejects.toThrow(/wasn't written by Orpheus API/);
        await installer.remove();
        expect(fs.readFileSync(path.join(binFolder(), 'orpheus'), 'utf8')).toBe('a binary');
    });

    it.each([
        ['an AppImage', 'linux' as const, { env: { APPIMAGE: '/tmp/Orpheus.AppImage' } }, 'appImage'],
        ['the disk image', 'darwin' as const, { execPath: '/Volumes/Orpheus API/Orpheus API.app/Contents/MacOS/Orpheus API' }, 'notInstalled'],
        ['a build without the bundle', 'linux' as const, { bundle: false }, 'notBuilt'],
    ])("can't install from %s", async (_name, platform, options, reason) => {
        const installer = new CommandLineInstaller(location(platform, options), new FakePath(false));
        expect((await installer.status()).unavailable).toBe(reason);
    });

    it.runIf(process.platform !== 'win32')('runs the command line through sh, with the arguments and exit code intact', async () => {
        const installer = new CommandLineInstaller(location(process.platform, { execPath: process.execPath, appFolder: path.join(root, "Orpheus's app") }), new FakePath(false));
        await installer.install();
        const args = ['send', 'a b.json', "it's", '$HOME', '--json'];
        const run = spawnSync(path.join(binFolder(), 'orpheus'), args, { encoding: 'utf8', env: { ...process.env, FAKE_EXIT: '3' } });
        expect(run.status, run.stderr).toBe(3);
        expect(JSON.parse(run.stdout)).toEqual({ args, asNode: '1' });
    });
});

describe('CommandLineInstaller with another copy of the app', () => {
    it('leaves a command that runs another copy still there, and repairs one whose app is gone', async () => {
        const installed = location('win32');
        fs.writeFileSync(installed.execPath, '');
        await new CommandLineInstaller(installed, new FakePath(true)).install();

        // A second copy, such as a development build.
        const other = new CommandLineInstaller(location('win32', { appFolder: path.join(root, 'dev') }), new FakePath(true));
        expect(await other.status()).toMatchObject({ installed: true, current: false });
        expect(other.target()).toBe(installed.execPath);
        expect(await other.refresh()).toBe(false);

        fs.rmSync(installed.execPath);
        expect(await other.refresh()).toBe(true);
        expect(await other.status()).toMatchObject({ installed: true, current: true });
    });

    it('writes Git Bash paths', () => {
        expect(CommandLineInstaller.msysPath('C:\\Users\\Ana\\Orpheus API.exe')).toBe('/c/Users/Ana/Orpheus API.exe');
    });
});
