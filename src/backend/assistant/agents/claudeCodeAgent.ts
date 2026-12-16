/**
 * The assistant backend that runs the user's own installed Claude Code,
 * signed in with their own Claude subscription.
 *
 * Orpheus only starts the CLI and reads its output. It never reads Claude
 * Code's credentials, never signs in for the user, and never calls Anthropic
 * with anything Claude Code holds.
 *
 * Each conversation gets its own `claude -p`, which takes one message after
 * another and saves none of them. Every built-in tool is removed, so the
 * model can do nothing but call Orpheus's MCP server. The tool rules
 * (sanitizing, run approvals, change proposals) therefore hold exactly as in
 * the in-app loop.
 */
import type { AgentTurnRequest } from '../../../shared/assistant/llm/agentBackend';
import { ProviderError, type ModelInfo } from '../../../shared/assistant/llm/chatProvider';
import { CliAgent, type CliSignIn } from './cliAgent';
import { CliCommon } from './cliCommon';
import { MCP_TOKEN_VARIABLE, type McpConnection } from './cliHost';
import { ClaudeConversation } from './claudeConversation';
import { ClaudeProcess } from './claudeProcess';
import { ClaudeModels } from './claudeModels';

const DISPLAY_NAME = 'Claude Code';

/**
 * The oldest version checked to support every flag used here. Older releases
 * may work, but untested ones are refused rather than half-working.
 */
export const CLAUDE_CODE_MINIMUM_VERSION = '2.1.348';

/**
 * Removed from the CLI's environment. Orpheus itself reads ANTHROPIC_API_KEY
 * for its API provider; inherited by Claude Code, it would bill the API
 * instead of using the subscription the user chose this backend for.
 */
const REMOVED_VARIABLES = ['ANTHROPIC_API_KEY'];

/**
 * Flags that keep a CLI run clear of the user's own Claude Code setup: no tools, settings, MCP servers or commands.
 * The empty values are written with "=" because wsl.exe refuses an empty argument.
 */
const ISOLATION_ARGS = ['--tools=', '--strict-mcp-config', '--setting-sources=', '--disable-slash-commands'];

/** Takes messages and control requests on stdin for as long as it is open, and keeps the conversation to the process. */
const STREAM_ARGS = ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'];

export class ClaudeCodeAgent extends CliAgent {
    //#region private
    /** Orpheus's server as Claude Code configures it, which fills in the token from the environment. */
    private static orpheusServer(connection: McpConnection): Record<string, unknown> {
        const token = `\${${MCP_TOKEN_VARIABLE}}`;
        return connection.kind === 'http'
            ? { type: 'http', url: connection.url, headers: { Authorization: `Bearer ${token}` } }
            : { type: 'stdio', command: connection.command, args: connection.args, env: { ...connection.env, [MCP_TOKEN_VARIABLE]: token } };
    }

    private arguments(request: AgentTurnRequest, connection: McpConnection): string[] {
        const mcpConfig = JSON.stringify({ mcpServers: { orpheus: ClaudeCodeAgent.orpheusServer(connection) } });
        return [
            '--include-partial-messages',
            '--mcp-config', mcpConfig,
            // Orpheus asks the user itself, inside its tools; the CLI must never wait on a prompt nobody sees.
            '--allowedTools', 'mcp__orpheus',
            '--permission-prompts', 'none',
            '--system-prompt', request.system,
            '--model', request.model,
        ];
    }

    private async open(args: string[] = [], add: Record<string, string> = {}): Promise<ClaudeProcess> {
        const launch = await this.launch([...STREAM_ARGS, ...ISOLATION_ARGS, ...args], { inWorkDir: true, remove: REMOVED_VARIABLES, add });
        const process = new ClaudeProcess({ displayName: DISPLAY_NAME, ...launch });
        process.start();
        return process;
    }
    //#endregion

    //#region protected
    protected readonly displayName = DISPLAY_NAME;
    protected readonly minimumVersion = CLAUDE_CODE_MINIMUM_VERSION;
    protected readonly signedOutPattern = /not logged in|please run \/login/i;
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
        const { executable, args, env } = await this.launch(['auth', 'status', '--json']);
        const { stdout } = await CliCommon.output(executable, args, env);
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
        const process = await this.open();
        try {
            const models = ClaudeModels.read(await process.control({ subtype: 'initialize' }));
            if (!models.length) throw new ProviderError(`${DISPLAY_NAME} did not list any models.`);
            return models;
        } finally {
            await process.close();
        }
    }

    protected async openConversation(request: AgentTurnRequest): Promise<ClaudeConversation> {
        const args = this.arguments(request, await this.host.connect(request.mcp));
        const process = await this.open(args, { [MCP_TOKEN_VARIABLE]: request.mcp.token });
        return new ClaudeConversation(process, request.mcp.url, request.model);
    }
    //#endregion

    //#region public
    public readonly id = 'claude-code';
    //#endregion
}
