/**
 * Runs a CLI installed in a WSL distribution, from Orpheus on Windows.
 *
 * Everything on the CLI's side is Linux: its path, its working folder, its
 * sign-in. Its stdin and stdout come through wsl.exe as they are, and it
 * reaches Orpheus's tools through the bridge (mcpBridge.ts).
 */
import { ProviderError } from '../../../shared/assistant/llm/chatProvider';
import type { AgentMcpAccess } from '../../../shared/assistant/llm/agentBackend';
import { MCP_TOKEN_VARIABLE, type CliHost, type CliLaunch, type CliLaunchOptions, type CliProgram, type McpConnection } from './cliHost';
import { Wsl } from './wsl';

/**
 * Finds `$1`, or checks the configured path `$2`, and prints the user's PATH
 * with it. The PATH is the one the user's login shell sets up, where CLI
 * installers and Node version managers add themselves; its other output is
 * skipped. Programs on Windows drives are passed over: those are Windows
 * installs, which WSL also puts on the PATH.
 */
const LOCATE_SCRIPT = String.raw`
set -f
login=$(getent passwd "$(id -u)" | cut -d: -f7)
path=$("$login" -lic 'echo __ORPHEUS_PATH__; printenv PATH' </dev/null 2>/dev/null | sed -n '/^__ORPHEUS_PATH__$/{n;p;q;}')
[ -n "$path" ] || path=$PATH
usable() {
    [ -f "$1" ] && [ -x "$1" ] || return 1
    case "$(wslpath -w "$1" 2>/dev/null)" in [A-Za-z]:*) return 1;; esac
}
found=
if [ -n "$2" ]; then
    configured=$2
    case "$2" in "~/"*) configured=$HOME/$(echo "$2" | cut -c3-);; esac
    usable "$configured" && found=$configured
else
    IFS=:
    for folder in $path "$HOME/.local/bin"; do
        if usable "$folder/$1"; then found=$folder/$1; break; fi
    done
fi
printf 'path=%s\nfound=%s\n' "$path" "$found"
`;

/** Makes the working folder for `$1` and prints its path. */
const WORK_DIR_SCRIPT = String.raw`folder=$HOME/.cache/orpheus-api/$1; mkdir -p "$folder" && printf '%s\n' "$folder"`;

/** The exit code of {@link WINDOWS_PROGRAM_SCRIPT} when Linux can't start Windows programs. */
const NO_INTEROP = 3;

/** Prints the Linux path of the Windows program `$1`. */
const WINDOWS_PROGRAM_SCRIPT = `ls /proc/sys/fs/binfmt_misc/WSLInterop* >/dev/null 2>&1 || exit ${NO_INTEROP}; wslpath -u "$1"`;

export interface McpBridgeProgram {
    /** Orpheus's own executable, which runs as plain Node. */
    executable: string;
    /** The bundled bridge (mcpBridgeMain.ts). */
    script: string;
}

export interface WslCliHostOptions {
    distro: string;
    /** The configured Linux path to the CLI; empty to find it. */
    path: string;
    /** Names the CLI's working folder. */
    workDirName: string;
    bridge: McpBridgeProgram;
    wsl?: Wsl;
}

interface Located {
    executable: string;
    /** The PATH the CLI runs with. */
    path: string;
}

export class WslCliHost implements CliHost {
    //#region private
    private readonly options: WslCliHostOptions;
    private readonly wsl: Wsl;
    private located: Promise<Located> | null = null;

    /** @throws ProviderError when the distribution is missing or doesn't start. */
    private async script(script: string, args: string[]): Promise<{ exitCode: number; stdout: string }> {
        const { distro } = this.options;
        // A wsl.exe that can't be started is told apart from a failed script below, by its missing exit code.
        const { exitCode, stdout } = await this.wsl.script(distro, script, args).catch(() => ({ exitCode: null, stdout: '' }));
        if (stdout.includes('WSL_E_DISTRO_NOT_FOUND')) {
            throw new ProviderError(`WSL has no distribution named ${distro}. Choose another in the assistant settings.`);
        }
        // wsl.exe's own failures are -1, which Windows reports unsigned; a script's are small.
        if (exitCode === null || exitCode < 0 || exitCode > 255) {
            throw new ProviderError(`WSL couldn't start ${distro}. Check that "wsl -d ${distro}" works in a terminal.`);
        }
        return { exitCode, stdout };
    }

    private async find(program: CliProgram): Promise<Located> {
        const { distro, path } = this.options;
        const { stdout } = await this.script(LOCATE_SCRIPT, [program.name, ...(path ? [path] : [])]);
        const executable = stdout.match(/^found=(.+)$/m)?.[1];
        if (!executable) {
            throw new ProviderError(path
                ? `${program.displayName} was not found at ${path} in ${distro}. Check the path in the assistant settings.`
                : `${program.displayName} is not installed in ${distro}, or not on the PATH there. Install it in ${distro}, then try again.`);
        }
        return { executable, path: stdout.match(/^path=(.*)$/m)?.[1] ?? '' };
    }

    /** Found once per host, since starting a login shell takes a moment; a failure is retried next time. */
    private locateOnce(program: CliProgram): Promise<Located> {
        this.located ??= this.find(program).catch(error => {
            this.located = null;
            throw error;
        });
        return this.located;
    }
    //#endregion

    //#region constructor
    constructor(options: WslCliHostOptions) {
        this.options = options;
        this.wsl = options.wsl ?? new Wsl();
    }
    //#endregion

    //#region public
    public get distro(): string {
        return this.options.distro;
    }

    public async locate(program: CliProgram): Promise<string> {
        return (await this.locateOnce(program)).executable;
    }

    public async launch(program: CliProgram, args: string[], options: CliLaunchOptions = {}): Promise<CliLaunch> {
        const { executable, path } = await this.locateOnce(program);
        const folder = options.inWorkDir ? await this.workDir() : '~';
        // Removed inside the distribution: its own profile may set them, whatever Windows has.
        const removed = (options.remove ?? []).flatMap(name => ['-u', name]);
        return {
            ...this.wsl.command(this.options.distro, folder, ['env', ...removed, `PATH=${path}`, executable, ...args]),
            env: this.wsl.environment(options.add ?? {}),
        };
    }

    public async workDir(): Promise<string> {
        const { stdout } = await this.script(WORK_DIR_SCRIPT, [this.options.workDirName]);
        const folder = stdout.trim();
        if (!folder) throw new ProviderError(`Orpheus couldn't make its working folder in ${this.options.distro}.`);
        return folder;
    }

    public async connect(mcp: AgentMcpAccess): Promise<McpConnection> {
        const { distro, bridge } = this.options;
        const { exitCode, stdout } = await this.script(WINDOWS_PROGRAM_SCRIPT, [bridge.executable]);
        if (exitCode === NO_INTEROP) {
            throw new ProviderError(`${distro} can't start Windows programs, which its CLIs need to reach Orpheus's tools. Turn on interop in its /etc/wsl.conf, then run "wsl --shutdown".`);
        }
        const command = stdout.trim();
        if (exitCode !== 0 || !command) throw new ProviderError(`${distro} can't reach Orpheus's own program at ${bridge.executable}.`);
        return {
            kind: 'stdio',
            command,
            args: [bridge.script, mcp.url],
            // Back on Windows, the bridge too sees only the variables named in WSLENV.
            env: { ELECTRON_RUN_AS_NODE: '1', WSLENV: `${MCP_TOKEN_VARIABLE}:ELECTRON_RUN_AS_NODE` },
            inherit: [MCP_TOKEN_VARIABLE, 'WSL_INTEROP'],
        };
    }
    //#endregion
}
