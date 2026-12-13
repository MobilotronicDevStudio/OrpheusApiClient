/**
 * What the CLI backends share: finding the user's installed CLI, building its
 * commands, and checking that it is installed, recent enough and signed in.
 * Each backend supplies the steps that differ: reading its version, asking
 * whether it is signed in, listing its models and running a turn.
 */
import { CLI_PROGRAMS, type CliProviderId, type CliStatus, type CliTerminalAction } from '../../../shared/assistant/assistantSettings';
import { ProviderError, type ModelInfo } from '../../../shared/assistant/llm/chatProvider';
import { ErrorCommon } from '../../../shared/common/errorCommon';
import type { AgentBackend, AgentTurnRequest, AgentTurnResult } from '../../../shared/assistant/llm/agentBackend';
import { CliCommon } from './cliCommon';
import type { TerminalCommand } from './terminalLauncher';

export interface CliAgentOptions {
    /** The configured path to the CLI; empty to find it. */
    path: string;
    /** An empty folder Orpheus owns, used as the CLI's working folder. */
    workDir: string;
    /** Runs this program, with these arguments first, instead of the CLI it finds. For tests. */
    launcher?: { executable: string; prefixArgs: string[] };
}

/** Whether the CLI is signed in, and on which plan; never the account itself. */
export interface CliSignIn {
    signedIn: boolean;
    plan?: string;
}

export abstract class CliAgent implements AgentBackend {
    //#region private
    private models: Promise<ModelInfo[]> | null = null;

    /** The installed version. Throws when the CLI doesn't start. */
    private async version(): Promise<string> {
        const command = this.command(['--version']);
        return this.versionOf(await CliCommon.capture(command.executable, command.args));
    }
    //#endregion

    //#region protected
    protected readonly options: CliAgentOptions;

    /** The name the user knows the CLI by. */
    protected abstract readonly displayName: string;
    /**
     * The oldest version checked to support everything used here. Older
     * releases may work, but untested ones are refused rather than half-working.
     */
    protected abstract readonly minimumVersion: string;
    /** Folders the CLI's own installer uses, searched even when they aren't on the PATH. */
    protected abstract readonly installFolders: string[];

    /** The version number in what `--version` printed. */
    protected abstract versionOf(output: string): string;

    /**
     * Asks the CLI whether it is signed in.
     *
     * @throws ProviderError, with words fit for the user, when it can't tell.
     */
    protected abstract checkSignIn(): Promise<CliSignIn>;

    /**
     * Asks the CLI for its models.
     *
     * @throws ProviderError when it can't be run, isn't signed in, or doesn't answer.
     */
    protected abstract fetchModels(): Promise<ModelInfo[]>;

    /** @throws ProviderError when the CLI isn't installed. */
    protected executable(): string {
        return this.options.launcher?.executable ?? CliCommon.locate(CLI_PROGRAMS[this.id].program, this.options.path, this.displayName, this.installFolders);
    }

    /** @throws ProviderError when the CLI isn't installed. */
    protected command(args: string[]): TerminalCommand {
        return { executable: this.executable(), args: [...(this.options.launcher?.prefixArgs ?? []), ...args] };
    }
    //#endregion

    //#region constructor
    constructor(options: CliAgentOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public readonly kind = 'agent';
    public abstract readonly id: CliProviderId;

    /** The models the user's CLI offers, asked once per backend; a failed ask is retried next time. */
    public listModels(): Promise<ModelInfo[]> {
        this.models ??= this.fetchModels().catch(error => {
            this.models = null;
            throw error;
        });
        return this.models;
    }

    /**
     * Whether the CLI is installed, recent enough, and signed in. Passes on
     * only the plan name: never the account's email, organization or ids.
     */
    public async status(): Promise<CliStatus> {
        let path: string;
        try {
            path = this.executable();
        } catch (error) {
            return { provider: this.id, installed: false, error: ErrorCommon.messageOf(error) };
        }
        let version: string;
        try {
            version = await this.version();
        } catch {
            return { provider: this.id, installed: true, path, version: '', supported: false, signedIn: false, error: `${this.displayName} didn't start. Check that it runs in a terminal.` };
        }
        const supported = CliCommon.compareVersions(version, this.minimumVersion) >= 0;
        const base = { provider: this.id, installed: true, path, version, supported } as const;
        if (!supported) return { ...base, signedIn: false, error: `Orpheus needs ${this.displayName} ${this.minimumVersion} or later.` };
        try {
            const signIn = await this.checkSignIn();
            return { ...base, signedIn: signIn.signedIn, ...(signIn.plan ? { plan: signIn.plan } : {}) };
        } catch (error) {
            return { ...base, signedIn: false, error: error instanceof ProviderError ? error.message : `Couldn't tell whether ${this.displayName} is signed in.` };
        }
    }

    /**
     * The command for a step the user takes in a terminal: signing in or updating.
     *
     * @throws ProviderError when the CLI isn't installed.
     */
    public terminalCommand(action: CliTerminalAction): TerminalCommand {
        return this.command([...CLI_PROGRAMS[this.id][action]]);
    }

    public abstract runTurn(request: AgentTurnRequest): Promise<AgentTurnResult>;
    //#endregion
}
