/**
 * Opens a CLI command in a terminal window the user can see and type in, for
 * the steps only the user may take: signing in to the CLI, or updating it.
 *
 * Orpheus starts the window and stays out of it: it doesn't read the output
 * or answer prompts. Works the same for every CLI; the caller says which
 * program to run with which arguments.
 *
 * Windows: a console program started straight from Orpheus gets no console
 * it can use, so PowerShell's Start-Process opens it in a new one. Its script
 * is fixed; the program and arguments reach it in environment variables, so
 * nothing the user configured is ever read as code.
 * macOS: Terminal can only run a script, which quotes each argument.
 * Linux: the terminal emulator takes the program and arguments as they are.
 */
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface TerminalCommand {
    executable: string;
    args: string[];
}

/** How to start a command in a new window, per platform. */
export type TerminalPlan =
    | { kind: 'startProcess'; executable: string; args: string[]; env: Record<string, string> }
    | { kind: 'script'; opener: string; openerArgs: string[]; script: string }
    | { kind: 'emulator'; executable: string; args: string[] }
    | { kind: 'none' };

/**
 * Linux terminal emulators, in order of preference, and how each takes a
 * program to run.
 */
const LINUX_TERMINALS: { name: string; runFlag: string[] }[] = [
    { name: 'x-terminal-emulator', runFlag: ['-e'] },
    { name: 'gnome-terminal', runFlag: ['--'] },
    { name: 'konsole', runFlag: ['-e'] },
    { name: 'xfce4-terminal', runFlag: ['-x'] },
    { name: 'kitty', runFlag: [] },
    { name: 'alacritty', runFlag: ['-e'] },
    { name: 'xterm', runFlag: ['-e'] },
];

/** The variables carrying the program and its arguments to the Windows script. */
const WINDOWS_PROGRAM_VARIABLE = 'ORPHEUS_TERMINAL_PROGRAM';
const WINDOWS_ARGUMENTS_VARIABLE = 'ORPHEUS_TERMINAL_ARGUMENTS';
const WINDOWS_SCRIPT =
    `$arguments = $env:${WINDOWS_ARGUMENTS_VARIABLE}; ` +
    `if ($arguments) { Start-Process -FilePath $env:${WINDOWS_PROGRAM_VARIABLE} -ArgumentList $arguments } ` +
    `else { Start-Process -FilePath $env:${WINDOWS_PROGRAM_VARIABLE} }`;

/**
 * Quotes a word for a Windows command line, as programs split it back
 * (CommandLineToArgvW): Start-Process passes the arguments on as one line.
 */
export function windowsQuote(word: string): string {
    if (word && !/[\s"]/.test(word)) return word;
    // Backslashes double only where a quote follows them.
    return `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

/** Single-quotes a word for a POSIX shell. */
function shellQuote(word: string): string {
    return `'${word.replace(/'/g, `'\\''`)}'`;
}

function onPath(name: string): string | undefined {
    for (const folder of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
        const candidate = path.join(folder, name);
        try {
            if (statSync(candidate).isFile()) return candidate;
        } catch {
            // Not in this folder.
        }
    }
    return undefined;
}

export class TerminalLauncher {
    //#region private
    private static start(executable: string, args: string[], options: { detached: boolean; windowsHide?: boolean; env?: NodeJS.ProcessEnv }): Promise<void> {
        return new Promise((resolve, reject) => {
            const child = spawn(executable, args, { stdio: 'ignore', ...options });
            child.once('error', reject);
            child.once('spawn', () => {
                child.unref();
                resolve();
            });
        });
    }
    //#endregion

    //#region public
    /**
     * How a command would open on a platform. `find` locates a program on
     * the PATH; given so tests can say which terminals exist.
     */
    public static plan(command: TerminalCommand, platform: NodeJS.Platform, find: (name: string) => string | undefined = onPath): TerminalPlan {
        if (platform === 'win32') {
            // Opens in the user's default terminal: Windows Terminal or the classic console.
            return {
                kind: 'startProcess',
                executable: 'powershell.exe',
                args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_SCRIPT],
                env: { [WINDOWS_PROGRAM_VARIABLE]: command.executable, [WINDOWS_ARGUMENTS_VARIABLE]: command.args.map(windowsQuote).join(' ') },
            };
        }
        if (platform === 'darwin') {
            const script = ['#!/bin/sh', [command.executable, ...command.args].map(shellQuote).join(' '), ''].join('\n');
            return { kind: 'script', opener: 'open', openerArgs: ['-a', 'Terminal'], script };
        }
        for (const terminal of LINUX_TERMINALS) {
            const found = find(terminal.name);
            if (found) return { kind: 'emulator', executable: found, args: [...terminal.runFlag, command.executable, ...command.args] };
        }
        return { kind: 'none' };
    }

    /**
     * Opens the command in a new terminal window, and returns once the window
     * is started; the command runs on in it.
     *
     * @throws Error when no terminal can be found (Linux), or the window fails to start.
     */
    public static async open(command: TerminalCommand): Promise<void> {
        const plan = TerminalLauncher.plan(command, process.platform);
        switch (plan.kind) {
            case 'startProcess':
                // PowerShell's own window stays hidden; the program's window doesn't. Not
                // detached: a detached PowerShell has no console and can't open one for
                // the program. It exits once the window is up, so needn't outlive Orpheus.
                return TerminalLauncher.start(plan.executable, plan.args, { detached: false, windowsHide: true, env: { ...process.env, ...plan.env } });
            case 'script': {
                const file = path.join(mkdtempSync(path.join(tmpdir(), 'orpheus-terminal-')), 'run.command');
                writeFileSync(file, plan.script, { encoding: 'utf-8', mode: 0o700 });
                chmodSync(file, 0o700);
                return TerminalLauncher.start(plan.opener, [...plan.openerArgs, file], { detached: true });
            }
            case 'emulator':
                return TerminalLauncher.start(plan.executable, plan.args, { detached: true });
            case 'none':
                throw new Error(`No terminal program was found. Open a terminal and run: ${[command.executable, ...command.args].join(' ')}`);
        }
    }
    //#endregion

}
