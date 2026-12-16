/**
 * What the CLI backends share: finding the user's installed CLI, building its
 * commands, checking that it is installed, recent enough and signed in, and
 * running turns in a conversation that keeps one process.
 * Each backend supplies the steps that differ: reading its version, asking
 * whether it is signed in, listing its models and opening a conversation.
 */
import { CLI_PROGRAMS, cliCommandLine, type CliProviderId, type CliStatus, type CliTerminalAction } from '../../../shared/assistant/assistantSettings';
import { ProviderError, type ModelInfo } from '../../../shared/assistant/llm/chatProvider';
import { ErrorCommon } from '../../../shared/common/errorCommon';
import type { AgentBackend, AgentTurnRequest, AgentTurnResult } from '../../../shared/assistant/llm/agentBackend';
import { CliCommon } from './cliCommon';
import type { CliConversation } from './cliConversation';
import type { CliHost, CliLaunch, CliLaunchOptions, CliProgram } from './cliHost';
import type { RunningConversations } from './runningConversations';
import type { TerminalCommand } from './terminalLauncher';

/** Whether the CLI is signed in, and on which plan; never the account itself. */
export interface CliSignIn {
    signedIn: boolean;
    plan?: string;
}

export abstract class CliAgent implements AgentBackend {
    //#region private
    private readonly conversations: RunningConversations;
    private models: Promise<ModelInfo[]> | null = null;

    /** The installed version. Throws when the CLI doesn't start. */
    private async version(): Promise<string> {
        const { executable, args, env } = await this.launch(['--version']);
        return this.versionOf(await CliCommon.capture(executable, args, env));
    }

    /** The conversation to continue, or a new one when there is none or its process is gone. */
    private async conversationFor(request: AgentTurnRequest): Promise<CliConversation> {
        const running = request.resumeId ? await this.conversations.resume(request.resumeId, request.mcp.url) : undefined;
        if (running) return running;
        const conversation = await this.openConversation(request);
        this.conversations.add(conversation);
        return conversation;
    }

    /** Words fit for the user, for a turn that failed. */
    private describeFailure(error: unknown): string {
        const message = ErrorCommon.messageOf(error);
        if (this.signedOutPattern.test(message)) return this.notSignedIn().message;
        return message.startsWith(this.displayName) ? message : `${this.displayName}: ${message}`;
    }
    //#endregion

    //#region protected
    protected readonly host: CliHost;

    /** The name the user knows the CLI by. */
    protected abstract readonly displayName: string;
    /**
     * The oldest version checked to support everything used here. Older
     * releases may work, but untested ones are refused rather than half-working.
     */
    protected abstract readonly minimumVersion: string;
    /** Folders the CLI's own installer uses, searched even when they aren't on the PATH. */
    protected abstract readonly installFolders: string[];

    /** Matches what the CLI says when a turn fails because it isn't signed in. */
    protected abstract readonly signedOutPattern: RegExp;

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

    /**
     * Starts a process for a new conversation, connected to Orpheus's tools and no others.
     *
     * @throws ProviderError when the CLI can't start one.
     */
    protected abstract openConversation(request: AgentTurnRequest): Promise<CliConversation>;

    protected get program(): CliProgram {
        return { name: CLI_PROGRAMS[this.id].program, displayName: this.displayName, installFolders: this.installFolders };
    }

    /** @throws ProviderError when the CLI isn't installed. */
    protected launch(args: string[], options?: CliLaunchOptions): Promise<CliLaunch> {
        return this.host.launch(this.program, args, options);
    }

    protected notSignedIn(): ProviderError {
        const where = this.host.distro ? `in ${this.host.distro}` : 'in a terminal';
        return new ProviderError(`${this.displayName} is not signed in. Sign in from the assistant panel, or run "${cliCommandLine(this.id, 'signIn')}" ${where}, then try again.`);
    }
    //#endregion

    //#region constructor
    constructor(host: CliHost, conversations: RunningConversations) {
        this.host = host;
        this.conversations = conversations;
    }
    //#endregion

    //#region public
    public readonly kind = 'agent';
    public abstract readonly id: CliProviderId;

    public get place(): string | undefined {
        return this.host.distro;
    }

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
        const where = { provider: this.id, ...(this.host.distro ? { distro: this.host.distro } : {}) };
        let path: string;
        try {
            path = await this.host.locate(this.program);
        } catch (error) {
            return { ...where, installed: false, error: ErrorCommon.messageOf(error) };
        }
        let version: string;
        try {
            version = await this.version();
        } catch {
            return { ...where, installed: true, path, version: '', supported: false, signedIn: false, error: `${this.displayName} didn't start. Check that it runs in a terminal.` };
        }
        const supported = CliCommon.compareVersions(version, this.minimumVersion) >= 0;
        const base = { ...where, installed: true, path, version, supported } as const;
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
    public async terminalCommand(action: CliTerminalAction): Promise<TerminalCommand> {
        const { executable, args } = await this.launch([...CLI_PROGRAMS[this.id][action]]);
        return { executable, args };
    }

    public async runTurn(request: AgentTurnRequest): Promise<AgentTurnResult> {
        if (request.signal?.aborted) return { stopReason: 'aborted', resumeId: request.resumeId };
        let { resumeId } = request;
        try {
            const conversation = await this.conversationFor(request);
            resumeId = conversation.id;
            return { ...await conversation.turn(request), resumeId };
        } catch (error) {
            return { stopReason: 'error', resumeId, error: this.describeFailure(error) };
        }
    }

    public async endConversation(resumeId: string): Promise<void> {
        await this.conversations.end(resumeId);
    }
    //#endregion
}
