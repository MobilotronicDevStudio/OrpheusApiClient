/** Runs a CLI installed on this computer. */
import { mkdirSync } from 'node:fs';
import type { AgentMcpAccess } from '../../../shared/assistant/llm/agentBackend';
import { CliCommon } from './cliCommon';
import type { CliHost, CliLaunch, CliLaunchOptions, CliProgram, McpConnection } from './cliHost';

export interface LocalCliHostOptions {
    /** The configured path to the CLI; empty to find it. */
    path: string;
    /** An empty folder Orpheus owns, used as the CLI's working folder. */
    workDir: string;
    /** Runs this program, with these arguments first, instead of the CLI it finds. For tests. */
    launcher?: { executable: string; prefixArgs: string[] };
}

export class LocalCliHost implements CliHost {
    //#region private
    private readonly options: LocalCliHostOptions;
    //#endregion

    //#region constructor
    constructor(options: LocalCliHostOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public readonly distro = undefined;

    public async locate(program: CliProgram): Promise<string> {
        return this.options.launcher?.executable
            ?? CliCommon.locate(program.name, this.options.path, program.displayName, program.installFolders);
    }

    public async launch(program: CliProgram, args: string[], options: CliLaunchOptions = {}): Promise<CliLaunch> {
        return {
            executable: await this.locate(program),
            args: [...(this.options.launcher?.prefixArgs ?? []), ...args],
            env: CliCommon.environment(options.remove ?? [], options.add ?? {}),
            ...(options.inWorkDir ? { cwd: await this.workDir() } : {}),
        };
    }

    public async workDir(): Promise<string> {
        mkdirSync(this.options.workDir, { recursive: true });
        return this.options.workDir;
    }

    public async connect(mcp: AgentMcpAccess): Promise<McpConnection> {
        return { kind: 'http', url: mcp.url };
    }
    //#endregion
}
