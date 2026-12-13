/**
 * The assistant backend that runs the user's own installed Claude Code,
 * signed in with their own Claude subscription.
 *
 * Orpheus only starts the CLI and reads its output. It never reads Claude
 * Code's credentials, never signs in for the user, and never calls Anthropic
 * with anything Claude Code holds.
 *
 * Each turn runs `claude -p` with every built-in tool removed, so the model
 * can do nothing but call Orpheus's MCP server. The tool rules (sanitizing,
 * run approvals, change proposals) therefore hold exactly as in the in-app
 * loop.
 */
import { mkdirSync } from 'node:fs';
import type { AgentTurnRequest, AgentTurnResult } from '../../../shared/assistant/llm/agentBackend';
import { ProviderError, type ModelInfo } from '../../../shared/assistant/llm/chatProvider';
import { cliCommandLine } from '../../../shared/assistant/assistantSettings';
import { CliAgent, type CliSignIn } from './cliAgent';
import { ErrorCommon } from '../../../shared/common/errorCommon';
import { CliCommon } from './cliCommon';
import { ClaudeStreamReader } from './claudeStreamReader';
import { ClaudeModels } from './claudeModels';

const DISPLAY_NAME = 'Claude Code';

/**
 * The oldest version checked to support every flag used here. Older releases
 * may work, but untested ones are refused rather than half-working.
 */
export const CLAUDE_CODE_MINIMUM_VERSION = '2.1.337';

/** Carries the MCP endpoint's token from our environment into the CLI's header. */
const TOKEN_VARIABLE = 'ORPHEUS_MCP_TOKEN';

/**
 * Removed from the CLI's environment. Orpheus itself reads ANTHROPIC_API_KEY
 * for its API provider; inherited by Claude Code, it would bill the API
 * instead of using the subscription the user chose this backend for.
 */
const REMOVED_VARIABLES = ['ANTHROPIC_API_KEY'];

/** Flags that keep a CLI run clear of the user's own Claude Code setup: no tools, settings, MCP servers or commands. */
const ISOLATION_ARGS = ['--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands'];

/**
 * The working folder must stay the same between turns: Claude Code files a
 * conversation under the folder it ran in, and only resumes it from there.
 */
export class ClaudeCodeAgent extends CliAgent {
    //#region private
    private arguments(request: AgentTurnRequest): string[] {
        const mcpConfig = JSON.stringify({
            mcpServers: {
                orpheus: { type: 'http', url: request.mcp.url, headers: { Authorization: `Bearer \${${TOKEN_VARIABLE}}` } },
            },
        });
        return [
            '--print',
            '--output-format', 'stream-json',
            '--verbose',
            '--include-partial-messages',
            // No built-in tools (no shell, no files, no web) and none of the user's own settings,
            // MCP servers or commands: Orpheus's tools are the only ones.
            ...ISOLATION_ARGS,
            '--mcp-config', mcpConfig,
            // Orpheus asks the user itself, inside its tools; the CLI must never wait on a prompt nobody sees.
            '--allowedTools', 'mcp__orpheus',
            '--permission-prompts', 'none',
            '--system-prompt', request.system,
            '--model', request.model,
            ...(request.resumeId ? ['--resume', request.resumeId] : []),
        ];
    }

    /** Words fit for the user, for a turn that failed. */
    private static describeFailure(message: string): string {
        if (/not logged in|please run \/login/i.test(message)) {
            return `${DISPLAY_NAME} is not signed in. Sign in from the assistant panel, or run "${cliCommandLine('claude-code', 'signIn')}" in a terminal, then try again.`;
        }
        return `${DISPLAY_NAME}: ${message}`;
    }

    private result(reader: ClaudeStreamReader, run: { exitCode: number | null; stderr: string; aborted: boolean }): AgentTurnResult {
        const resumeId = reader.sessionId;
        if (run.aborted) return { stopReason: 'aborted', resumeId };
        const outcome = reader.outcome;
        if (outcome?.kind === 'success') return { stopReason: 'end', resumeId };
        if (outcome?.kind === 'max-turns') {
            return { stopReason: 'max-rounds', resumeId, error: `${DISPLAY_NAME} stopped after its maximum number of steps. Ask it to continue if needed.` };
        }
        const message = outcome?.kind === 'error'
            ? outcome.message
            : run.stderr || `exited with code ${run.exitCode} before finishing its reply.`;
        return { stopReason: 'error', resumeId, error: ClaudeCodeAgent.describeFailure(message) };
    }
    //#endregion

    //#region protected
    protected readonly displayName = DISPLAY_NAME;
    protected readonly minimumVersion = CLAUDE_CODE_MINIMUM_VERSION;
    protected readonly installFolders: string[] = [];

    /** `claude --version` prints the version first: "2.1.337 (Claude Code)". */
    protected versionOf(output: string): string {
        return output.trim().split(/\s+/)[0] ?? '';
    }

    /**
     * What `claude auth status` says, never more than whether, and on which
     * plan. Signed out, it answers with exit code 1, so the code is ignored.
     * Its output names the account, so none of it goes into an error.
     */
    protected async checkSignIn(): Promise<CliSignIn> {
        const command = this.command(['auth', 'status', '--json']);
        const { stdout } = await CliCommon.output(command.executable, command.args);
        let auth: { loggedIn?: unknown; subscriptionType?: unknown };
        try {
            auth = JSON.parse(stdout) as typeof auth;
        } catch {
            throw new ProviderError(`Couldn't tell whether ${DISPLAY_NAME} is signed in.`);
        }
        const signedIn = auth.loggedIn === true;
        return { signedIn, ...(signedIn && typeof auth.subscriptionType === 'string' ? { plan: auth.subscriptionType } : {}) };
    }

    /** Asks the CLI for its models without starting a conversation. */
    protected async fetchModels(): Promise<ModelInfo[]> {
        // Signed out, the CLI still answers, with a generic list rather than the plan's.
        if (!(await this.checkSignIn()).signedIn) {
            throw new ProviderError(`Sign in to ${DISPLAY_NAME} to see your models.`);
        }
        mkdirSync(this.options.workDir, { recursive: true });
        let reply: ReturnType<typeof ClaudeModels.readReply>;
        const run = await CliCommon.run({
            ...this.command(['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', ...ISOLATION_ARGS]),
            cwd: this.options.workDir,
            env: CliCommon.environment(REMOVED_VARIABLES, {}),
            stdin: ClaudeModels.request(),
            onLine: line => { reply ??= ClaudeModels.readReply(line); },
        });
        if (reply?.kind === 'models' && reply.models.length) return reply.models;
        const message = reply?.kind === 'error' ? reply.message : run.stderr || 'it did not list its models.';
        throw new ProviderError(ClaudeCodeAgent.describeFailure(message));
    }
    //#endregion

    //#region public
    public readonly id = 'claude-code';

    public async runTurn(request: AgentTurnRequest): Promise<AgentTurnResult> {
        const reader = new ClaudeStreamReader(request.onEvent);
        try {
            mkdirSync(this.options.workDir, { recursive: true });
            const command = this.command(this.arguments(request));
            const run = await CliCommon.run({
                ...command,
                cwd: this.options.workDir,
                env: CliCommon.environment(REMOVED_VARIABLES, { [TOKEN_VARIABLE]: request.mcp.token }),
                stdin: request.userText,
                signal: request.signal,
                onLine: line => reader.readLine(line),
            });
            reader.end();
            return this.result(reader, run);
        } catch (error) {
            reader.end();
            const message = error instanceof ProviderError ? error.message : ClaudeCodeAgent.describeFailure(ErrorCommon.messageOf(error));
            return { stopReason: 'error', resumeId: reader.sessionId, error: message };
        }
    }
    //#endregion
}
