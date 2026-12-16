/**
 * Windows Subsystem for Linux, through its own `wsl.exe`.
 *
 * Programs start with `--exec`, which passes arguments on without a shell in
 * between. One thing doesn't survive it: wsl.exe refuses an empty argument.
 */
import path from 'node:path';
import { CliCommon } from './cliCommon';
import type { TerminalCommand } from './terminalLauncher';

/** Long enough for a distribution that isn't running to start. */
const START_TIMEOUT_MS = 60_000;

const LIST_TIMEOUT_MS = 10_000;

/** Docker Desktop's own distributions, which hold no user and no CLI. */
const INTERNAL_DISTRIBUTIONS = /^docker-desktop/i;

export class Wsl {
    //#region private
    private readonly executable: string;
    private readonly prefixArgs: string[];
    //#endregion

    //#region constructor
    /** `launcher` runs in place of wsl.exe, for tests. */
    constructor(launcher?: { executable: string; prefixArgs: string[] }) {
        this.executable = launcher?.executable ?? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe');
        this.prefixArgs = launcher?.prefixArgs ?? [];
    }
    //#endregion

    //#region public
    /** The user's distributions; none when WSL isn't installed. Starts none of them. */
    public async distributions(): Promise<string[]> {
        try {
            const listed = await CliCommon.output(this.executable, [...this.prefixArgs, '--list', '--quiet'], this.environment({}), LIST_TIMEOUT_MS);
            if (listed.exitCode !== 0) return [];
            return listed.stdout.split(/\r?\n/).map(name => name.trim()).filter(name => name && !INTERNAL_DISTRIBUTIONS.test(name));
        } catch {
            // No wsl.exe on this computer.
            return [];
        }
    }

    /** The command that runs a program in a distribution, in `folder` there. */
    public command(distro: string, folder: string, command: string[]): TerminalCommand {
        return { executable: this.executable, args: [...this.prefixArgs, '--distribution', distro, '--cd', folder, '--exec', ...command] };
    }

    /**
     * The environment for wsl.exe. Linux programs see only the variables
     * named in WSLENV, so those in `add` are named there, after the user's own.
     */
    public environment(add: Record<string, string>): NodeJS.ProcessEnv {
        const shared = [process.env.WSLENV, ...Object.keys(add)].filter(Boolean).join(':');
        // Without WSL_UTF8, wsl.exe writes its own messages in UTF-16.
        return { ...process.env, ...add, WSL_UTF8: '1', WSLENV: shared };
    }

    /**
     * Runs a POSIX shell script in a distribution, with `args` as its `$1`, `$2`...
     *
     * @throws Error when wsl.exe can't be started.
     */
    public script(distro: string, script: string, args: string[]): Promise<{ exitCode: number | null; stdout: string }> {
        const command = this.command(distro, '~', ['sh', '-c', script, 'sh', ...args]);
        return CliCommon.output(command.executable, command.args, this.environment({}), START_TIMEOUT_MS);
    }
    //#endregion
}
