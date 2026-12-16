/**
 * Finding and running a coding-agent CLI as a child process.
 *
 * Never through a shell: arguments go to the program as they are, and the
 * user's text goes in on stdin, so nothing in a prompt or a path is ever
 * parsed as a command. On Windows that rules out the `.cmd` shims a package
 * manager installs, which only run through cmd.exe; those installs are
 * reported with a hint instead of run.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { ProviderError } from '../../../shared/assistant/llm/chatProvider';

/** stderr kept for error messages; the start is usually the useful part. */
const MAX_STDERR_CHARS = 8_000;

const CAPTURE_TIMEOUT_MS = 20_000;

/** Where Windows keeps the user's and the system's saved PATH. */
const SAVED_PATH_KEYS = [
    'HKCU\\Environment',
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
];

export interface CliRunOptions {
    executable: string;
    args: string[];
    cwd?: string;
    env: NodeJS.ProcessEnv;
    stdin?: string;
    signal?: AbortSignal;
    /** Each complete stdout line, in order. */
    onLine: (line: string) => void;
}

export interface CliRunResult {
    exitCode: number | null;
    stderr: string;
    aborted: boolean;
}

export class CliCommon {
    //#region private
    /**
     * Folders searched besides the PATH. An app started from the desktop
     * often gets a shorter PATH than a terminal, and these are where the CLIs'
     * own installers put them.
     */
    private static extraFolders(): string[] {
        const home = homedir();
        return process.platform === 'win32'
            ? [path.join(home, '.local', 'bin')]
            : [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
    }

    /**
     * The PATH as saved in Windows' settings now, which may be newer than the
     * one Orpheus started with: a CLI installed while Orpheus (or the
     * terminal that started it) was open is on it, though not on ours.
     */
    private static savedWindowsPath(): string[] {
        const folders: string[] = [];
        for (const key of SAVED_PATH_KEYS) {
            try {
                const output = execFileSync('reg.exe', ['query', key, '/v', 'Path'], { encoding: 'utf8', windowsHide: true, timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] });
                folders.push(...CliCommon.readRegistryPath(output, process.env));
            } catch {
                // No saved PATH there, or the registry can't be read: the other places still count.
            }
        }
        return folders;
    }

    private static findIn(folders: string[], executable: string): string | undefined {
        for (const folder of folders) {
            const candidate = path.join(folder, executable);
            if (CliCommon.isFile(candidate)) return candidate;
        }
        return undefined;
    }

    private static isFile(candidate: string): boolean {
        try {
            return statSync(candidate).isFile();
        } catch {
            return false;
        }
    }
    //#endregion

    //#region public
    /** Compares dotted version numbers: negative when `a` is older than `b`, 0 when equal. */
    public static compareVersions(a: string, b: string): number {
        const parse = (v: string) => v.split('.').map(part => parseInt(part, 10) || 0);
        const [x, y] = [parse(a), parse(b)];
        for (let i = 0; i < Math.max(x.length, y.length); i++) {
            const difference = (x[i] ?? 0) - (y[i] ?? 0);
            if (difference) return difference;
        }
        return 0;
    }

    /**
     * The absolute path of a CLI: the configured one, or the first found on
     * the PATH and the installers' usual folders.
     *
     * @throws ProviderError when it is not installed, or only as a Windows
     * `.cmd` shim, with a message saying what to do.
     */
    /**
     * Finds a CLI's program: the configured path if there is one, otherwise on
     * the PATH, in the folders CLI installers commonly use, and in this CLI's
     * own `installFolders`. On Windows, a PATH saved since Orpheus started
     * counts too.
     *
     * @throws ProviderError when it isn't found, or only a `.cmd` shim is.
     */
    public static locate(name: string, configured: string, displayName: string, installFolders: string[] = []): string {
        if (configured) {
            if (!CliCommon.isFile(configured)) throw new ProviderError(`${displayName} was not found at ${configured}. Check the path in the assistant settings.`);
            if (/\.(cmd|bat)$/i.test(configured)) throw new ProviderError(CliCommon.shimMessage(displayName));
            return configured;
        }

        const executable = process.platform === 'win32' ? `${name}.exe` : name;
        const folders = [...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean), ...CliCommon.extraFolders(), ...installFolders];
        const found = CliCommon.findIn(folders, executable);
        if (found) return found;
        // Read only when needed: most lookups find the CLI on our own PATH.
        if (process.platform === 'win32') {
            const saved = CliCommon.savedWindowsPath();
            folders.push(...saved);
            const foundSaved = CliCommon.findIn(saved, executable);
            if (foundSaved) return foundSaved;
        }
        if (process.platform === 'win32' && folders.some(folder => existsSync(path.join(folder, `${name}.cmd`)))) {
            throw new ProviderError(CliCommon.shimMessage(displayName));
        }
        throw new ProviderError(`${displayName} is not installed, or not on the PATH. Install it, sign in once in a terminal, then try again.`);
    }

    /**
     * The folders in `reg query ... /v Path` output, with `%VARIABLE%`s
     * expanded from `env` (names matched without regard to case, as Windows does).
     */
    public static readRegistryPath(output: string, env: NodeJS.ProcessEnv): string[] {
        const line = output.split(/\r?\n/).find(l => /^\s*Path\s+REG_(EXPAND_)?SZ\s+/i.test(l));
        if (!line) return [];
        const value = line.replace(/^\s*Path\s+REG_(EXPAND_)?SZ\s+/i, '');
        const lookup = new Map(Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]));
        return value
            .split(';')
            .map(folder => folder.trim().replace(/%([^%]+)%/g, (whole, variable: string) => lookup.get(variable.toLowerCase()) ?? whole))
            .filter(folder => folder && !folder.includes('%'));
    }

    public static shimMessage(displayName: string): string {
        return `Orpheus can't run the ${displayName} installed by a package manager on Windows. Install ${displayName}'s native build, or set the path to its .exe in the assistant settings.`;
    }

    /**
     * The environment for a CLI: the app's own, minus the variables that
     * would change how it signs in.
     */
    public static environment(remove: readonly string[], add: Record<string, string>): NodeJS.ProcessEnv {
        const env: NodeJS.ProcessEnv = { ...process.env, ...add };
        for (const name of remove) delete env[name];
        return env;
    }

    /**
     * Runs a short command and returns its stdout.
     *
     * @throws Error when it fails to start, exits with an error, or takes too long.
     */
    /**
     * Runs a short command and returns its output and exit code, whatever the
     * code: for commands that answer with a non-zero code, such as a sign-in
     * check while signed out.
     */
    public static output(executable: string, args: string[], env: NodeJS.ProcessEnv = process.env, timeout = CAPTURE_TIMEOUT_MS): Promise<{ exitCode: number | null; stdout: string }> {
        return new Promise((resolve, reject) => {
            const child = spawn(executable, args, { env, windowsHide: true, timeout, stdio: ['ignore', 'pipe', 'ignore'] });
            let stdout = '';
            child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
            child.on('error', reject);
            child.on('close', exitCode => resolve({ exitCode, stdout }));
        });
    }

    public static capture(executable: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
        return new Promise((resolve, reject) => {
            const child = spawn(executable, args, { env, windowsHide: true, timeout: CAPTURE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
            let stdout = '';
            let stderr = '';
            child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
            child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
            child.on('error', reject);
            child.on('close', code => {
                if (code === 0) resolve(stdout);
                else reject(new Error(stderr.trim() || stdout.trim() || `${path.basename(executable)} exited with code ${code}.`));
            });
        });
    }

    /**
     * Runs a CLI to its end, passing stdout on line by line. Stopping the
     * signal ends the process. Never rejects for the process's own failures:
     * the exit code and stderr come back for the caller to judge.
     *
     * @throws Error only when the process cannot be started at all.
     */
    public static run(options: CliRunOptions): Promise<CliRunResult> {
        return new Promise((resolve, reject) => {
            const child = spawn(options.executable, options.args, {
                cwd: options.cwd, env: options.env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
            });

            let aborted = false;
            const abort = () => {
                aborted = true;
                child.kill();
            };
            if (options.signal?.aborted) abort();
            options.signal?.addEventListener('abort', abort, { once: true });

            let pending = '';
            child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
                pending += chunk;
                let end: number;
                while ((end = pending.indexOf('\n')) >= 0) {
                    const line = pending.slice(0, end).trim();
                    pending = pending.slice(end + 1);
                    if (line) options.onLine(line);
                }
            });

            let stderr = '';
            child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
                if (stderr.length < MAX_STDERR_CHARS) stderr = (stderr + chunk).slice(0, MAX_STDERR_CHARS);
            });

            // A CLI that exits before reading stdin closes the pipe; that is its error to report, not ours.
            child.stdin.on('error', () => {});
            child.stdin.end(options.stdin ?? '');

            child.on('error', error => {
                options.signal?.removeEventListener('abort', abort);
                reject(error);
            });
            child.on('close', exitCode => {
                options.signal?.removeEventListener('abort', abort);
                if (pending.trim()) options.onLine(pending.trim());
                resolve({ exitCode, stderr: stderr.trim(), aborted });
            });
        });
    }
    //#endregion
}
