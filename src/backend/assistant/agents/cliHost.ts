/**
 * Where a coding-agent CLI runs: this computer (`LocalCliHost`), or a Linux
 * distribution in WSL (`WslCliHost`). A backend asks its host to find and
 * launch the CLI, and stays the same for both.
 */
import type { AgentMcpAccess } from '../../../shared/assistant/llm/agentBackend';
import type { TerminalCommand } from './terminalLauncher';

/** Carries the MCP endpoint's token to the CLI, never its command line, which other programs can read. */
export const MCP_TOKEN_VARIABLE = 'ORPHEUS_MCP_TOKEN';

export interface CliProgram {
    /** The program's name, without an extension. */
    name: string;
    /** The name the user knows it by. */
    displayName: string;
    /** Folders its own installer uses on this computer, searched even when they aren't on the PATH. */
    installFolders: string[];
}

export interface CliLaunchOptions {
    /** Runs the CLI in its working folder. */
    inWorkDir?: boolean;
    /** Variables the CLI must not see, such as an API key that would be billed instead of the subscription. */
    remove?: readonly string[];
    add?: Record<string, string>;
}

/** A command ready to start on this computer, whichever host the CLI itself runs in. */
export interface CliLaunch extends TerminalCommand {
    cwd?: string;
    env: NodeJS.ProcessEnv;
}

/**
 * How a CLI on a host reaches Orpheus's MCP endpoint. Over HTTP the token is a
 * bearer token; a stdio server reads it from {@link MCP_TOKEN_VARIABLE}.
 */
export type McpConnection =
    | { kind: 'http'; url: string }
    | {
        kind: 'stdio';
        command: string;
        args: string[];
        env: Record<string, string>;
        /** Variables to pass on from the CLI's own environment. */
        inherit: string[];
    };

export interface CliHost {
    /** The WSL distribution; undefined on this computer. */
    readonly distro: string | undefined;
    /**
     * The CLI's path on the host.
     *
     * @throws ProviderError, with words fit for the user, when it isn't found.
     */
    locate(program: CliProgram): Promise<string>;
    /** @throws ProviderError when the CLI isn't found. */
    launch(program: CliProgram, args: string[], options?: CliLaunchOptions): Promise<CliLaunch>;
    /** The CLI's working folder as the CLI sees it: empty, Orpheus's own, the same every time. */
    workDir(): Promise<string>;
    /** @throws ProviderError when the CLI can't reach the endpoint from its host. */
    connect(mcp: AgentMcpAccess): Promise<McpConnection>;
}
