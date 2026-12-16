/**
 * The assistant backend that runs the user's own installed Codex CLI, signed
 * in with their own ChatGPT plan.
 *
 * Orpheus only starts the CLI and talks to it. It never reads Codex's
 * credentials, never signs in for the user, and never calls OpenAI with
 * anything Codex holds.
 *
 * Orpheus speaks Codex's app-server protocol (`codex app-server`), the one
 * Codex's editor extensions use. Each conversation gets its own app-server
 * process and an ephemeral thread: nothing is written to the user's Codex
 * history, and the process ends with the conversation.
 *
 * Every Codex feature that gives the model tools of its own is turned off,
 * the user's own MCP servers are turned off, the sandbox is read-only and
 * approvals are never asked: the model can do nothing but call Orpheus's MCP
 * server, whose tool rules (sanitizing, run approvals, change proposals)
 * therefore hold exactly as in the in-app loop.
 */
import { homedir } from 'node:os';
import path from 'node:path';
import type { AgentTurnRequest, AgentTurnResult } from '../../../shared/assistant/llm/agentBackend';
import { ProviderError, type ModelInfo } from '../../../shared/assistant/llm/chatProvider';
import { cliCommandLine } from '../../../shared/assistant/assistantSettings';
import { ErrorCommon } from '../../../shared/common/errorCommon';
import { CliAgent, type CliSignIn } from './cliAgent';
import { CliCommon } from './cliCommon';
import { MCP_TOKEN_VARIABLE, type McpConnection } from './cliHost';
import { JsonRpcProcess, type Json } from './jsonRpcProcess';
import { CodexTurnReader, ORPHEUS_SERVER } from './codexTurnReader';

const DISPLAY_NAME = 'Codex';

/**
 * The oldest version checked to support the protocol and settings used here.
 * Older releases may work, but untested ones are refused rather than half-working.
 */
export const CODEX_MINIMUM_VERSION = '0.174.0';

/**
 * Removed from Codex's environment. Orpheus itself reads OPENAI_API_KEY for
 * its API provider; inherited by Codex, a key would bill the API instead of
 * using the plan the user chose this backend for.
 */
const REMOVED_VARIABLES = ['OPENAI_API_KEY', 'CODEX_API_KEY'];

/**
 * Codex features that give the model tools or behaviour of their own: a
 * shell, plugins and apps (which bring their own MCP servers), a browser,
 * computer use, subagents, memories, hooks. Turned off through `-c`, which
 * ignores a name a newer Codex no longer knows instead of refusing to start.
 */
const DISABLED_FEATURES = [
    'apps',
    'browser_use',
    'browser_use_external',
    'computer_use',
    'goals',
    'hooks',
    'image_generation',
    'in_app_browser',
    'memories',
    'multi_agent',
    'multi_agent_v2',
    'plugins',
    'shell_tool',
    'unified_exec',
    'unified_exec_tty',
    'view_image',
];

/** Identifies Orpheus to Codex, as its protocol asks of every client. */
const CLIENT_INFO = { name: 'orpheus_api', title: 'Orpheus API', version: '1' };

/** How long Codex waits for the bridge to Orpheus's tools: the first Windows program started from WSL can be slow. */
const BRIDGE_START_SECONDS = 30;

/** How long Stop waits for Codex to end the turn before stopping the process. */
const INTERRUPT_GRACE_MS = 10_000;

/** A conversation's running app-server and its thread. */
interface Conversation {
    server: JsonRpcProcess;
    threadId: string;
    mcpUrl: string;
}

export class CodexAgent extends CliAgent {
    //#region private
    /**
     * The running conversations, by thread id. Kept apart from any one
     * backend object, which Orpheus may recreate between turns.
     */
    private static readonly conversations = new Map<string, Conversation>();

    private static featureArgs(): string[] {
        return DISABLED_FEATURES.flatMap(feature => ['-c', `features.${feature}=false`]);
    }

    /**
     * The names of the MCP servers in the user's own Codex configuration,
     * each to be turned off. Only the names are read.
     */
    private async userMcpServers(): Promise<string[]> {
        const { executable, args, env } = await this.launch(['mcp', 'list', '--json', ...CodexAgent.featureArgs()]);
        try {
            const listed = JSON.parse(await CliCommon.capture(executable, args, env)) as unknown;
            return Array.isArray(listed)
                ? listed.map(entry => (entry as { name?: unknown }).name).filter((name): name is string => typeof name === 'string' && name !== ORPHEUS_SERVER)
                : [];
        } catch {
            throw new ProviderError(`${DISPLAY_NAME} couldn't list its MCP servers, so Orpheus can't make sure only its own tools are used.`);
        }
    }

    /** Orpheus's server as a Codex setting. JSON's strings and arrays of them are also TOML's. */
    private static orpheusServer(connection: McpConnection): string {
        const fields = connection.kind === 'http'
            ? [`url=${JSON.stringify(connection.url)}`, `bearer_token_env_var="${MCP_TOKEN_VARIABLE}"`]
            : [
                `command=${JSON.stringify(connection.command)}`,
                `args=${JSON.stringify(connection.args)}`,
                `env={${Object.entries(connection.env).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(',')}}`,
                `env_vars=${JSON.stringify(connection.inherit)}`,
                `startup_timeout_sec=${BRIDGE_START_SECONDS}`,
            ];
        // Orpheus asks the user itself, inside its tools, so Codex needn't.
        return `mcp_servers.${ORPHEUS_SERVER}={${fields.join(',')},default_tools_approval_mode="approve"}`;
    }

    /** Starts an app-server and introduces Orpheus to it; with Orpheus's tools when `mcp` is given. */
    private async openServer(mcp?: AgentTurnRequest['mcp']): Promise<JsonRpcProcess> {
        const args = ['app-server', ...CodexAgent.featureArgs(), '-c', 'web_search="disabled"'];
        if (mcp) {
            for (const name of await this.userMcpServers()) {
                // A plain name is the only kind a `-c` path reliably reaches.
                if (!/^[A-Za-z0-9_-]+$/.test(name)) {
                    throw new ProviderError(`${DISPLAY_NAME} has an MCP server named "${name}" that Orpheus can't turn off for its conversations. Rename it in Codex's settings to use Codex here.`);
                }
                args.push('-c', `mcp_servers.${name}.enabled=false`);
            }
            args.push('-c', CodexAgent.orpheusServer(await this.host.connect(mcp)));
        }
        const server = new JsonRpcProcess({
            displayName: DISPLAY_NAME,
            ...await this.launch(args, {
                inWorkDir: true,
                remove: REMOVED_VARIABLES,
                add: mcp ? { [MCP_TOKEN_VARIABLE]: mcp.token } : {},
            }),
        });
        try {
            await server.request('initialize', { clientInfo: CLIENT_INFO });
            server.notify('initialized');
            return server;
        } catch (error) {
            await server.close();
            throw error;
        }
    }

    /** Whether Codex is signed in, and on which plan; never the account itself. */
    private static async account(server: JsonRpcProcess): Promise<CliSignIn> {
        const reply = await server.request('account/read', {});
        const account = reply.account as { planType?: unknown } | null | undefined;
        if (!account) return { signedIn: false };
        return { signedIn: true, ...(typeof account.planType === 'string' ? { plan: account.planType } : {}) };
    }

    private notSignedIn(): ProviderError {
        const where = this.host.distro ? `in ${this.host.distro}` : 'in a terminal';
        return new ProviderError(`${DISPLAY_NAME} is not signed in. Sign in from the assistant panel, or run "${cliCommandLine('codex', 'signIn')}" ${where}, then try again.`);
    }

    private static toModel(entry: Json): ModelInfo | null {
        const id = typeof entry.model === 'string' ? entry.model : typeof entry.id === 'string' ? entry.id : '';
        if (!id || entry.hidden === true) return null;
        return {
            id,
            ...(typeof entry.displayName === 'string' ? { displayName: entry.displayName } : {}),
            ...(typeof entry.description === 'string' ? { details: entry.description } : {}),
            ...(entry.isDefault === true ? { recommended: true } : {}),
            supportsTools: true,
            cost: 'subscription',
        };
    }

    /** The conversation to continue, or a new one when there is none or it can't go on. */
    private async conversationFor(request: AgentTurnRequest): Promise<Conversation> {
        const existing = request.resumeId ? CodexAgent.conversations.get(request.resumeId) : undefined;
        if (existing?.server.running && existing.mcpUrl === request.mcp.url) return existing;
        if (existing) await this.endConversation(request.resumeId!);

        const server = await this.openServer(request.mcp);
        try {
            if (!(await CodexAgent.account(server)).signedIn) throw this.notSignedIn();
            const reply = await server.request('thread/start', {
                cwd: await this.host.workDir(),
                model: request.model,
                baseInstructions: request.system,
                // Nothing to write and nothing to ask: Orpheus's tools are the only way to act.
                sandbox: 'read-only',
                approvalPolicy: 'never',
                // Kept in the process only: the user's Codex history stays theirs.
                ephemeral: true,
            });
            const threadId = (reply.thread as Json | undefined)?.id;
            if (typeof threadId !== 'string') throw new ProviderError(`${DISPLAY_NAME} didn't start a conversation.`);
            const conversation = { server, threadId, mcpUrl: request.mcp.url };
            CodexAgent.conversations.set(threadId, conversation);
            return conversation;
        } catch (error) {
            await server.close();
            throw error;
        }
    }

    /** Runs one turn on the conversation's thread, until Codex says it ended. */
    private async turn(conversation: Conversation, request: AgentTurnRequest, reader: CodexTurnReader): Promise<void> {
        const { server, threadId } = conversation;
        let turnId: string | undefined;
        let killTimer: NodeJS.Timeout | undefined;
        let stopListening = () => {};
        let resolveEnded = () => {};
        const ended = new Promise<void>(resolve => { resolveEnded = resolve; });
        // Checked after every notification, and after setTurn: notifications held
        // back until the turn id was known may already hold the turn's end.
        const checkEnded = () => {
            if (!reader.outcome) return;
            stopListening();
            resolveEnded();
        };
        stopListening = server.listen((method, params) => {
            reader.read(method, params);
            checkEnded();
        });
        const interrupt = () => {
            // Without a turn id there is nothing to interrupt yet; called again once there is.
            if (!turnId) return;
            void server.request('turn/interrupt', { threadId, turnId }).catch(() => {});
            // A Codex that doesn't stop is stopped, and its conversation with it.
            killTimer ??= setTimeout(() => void this.endConversation(threadId), INTERRUPT_GRACE_MS);
        };
        request.signal?.addEventListener('abort', interrupt, { once: true });
        try {
            const reply = await server.request('turn/start', {
                threadId,
                model: request.model,
                input: [{ type: 'text', text: request.userText }],
            });
            turnId = (reply.turn as Json | undefined)?.id as string | undefined;
            if (!turnId) throw new ProviderError(`${DISPLAY_NAME} didn't start the turn.`);
            reader.setTurn(turnId);
            checkEnded();
            if (request.signal?.aborted && !reader.outcome) interrupt();
            await ended;
        } finally {
            stopListening();
            request.signal?.removeEventListener('abort', interrupt);
            clearTimeout(killTimer);
        }
    }

    /** Words fit for the user, for a turn that failed. */
    private describeFailure(message: string): string {
        if (/not (logged|signed) in|unauthori[sz]ed|\b401\b|login required/i.test(message)) return this.notSignedIn().message;
        return message.startsWith(DISPLAY_NAME) ? message : `${DISPLAY_NAME}: ${message}`;
    }
    //#endregion

    //#region protected
    protected readonly displayName = DISPLAY_NAME;
    protected readonly minimumVersion = CODEX_MINIMUM_VERSION;
    /** Where Codex's own installer puts it. */
    protected readonly installFolders = process.platform === 'win32'
        ? [path.join(process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local'), 'Programs', 'OpenAI', 'Codex', 'bin')]
        : [];

    /** `codex --version` prints "codex-cli 0.174.0". */
    protected versionOf(output: string): string {
        return output.match(/\d+\.\d+\.\d+/)?.[0] ?? '';
    }

    protected async checkSignIn(): Promise<CliSignIn> {
        const server = await this.openServer();
        try {
            return await CodexAgent.account(server);
        } finally {
            await server.close();
        }
    }

    /** Asks Codex for the models its own picker shows, without starting a conversation. */
    protected async fetchModels(): Promise<ModelInfo[]> {
        const server = await this.openServer();
        try {
            // Signed out, Codex still answers, with a generic list rather than the plan's.
            if (!(await CodexAgent.account(server)).signedIn) throw new ProviderError(`Sign in to ${DISPLAY_NAME} to see your models.`);
            const models: ModelInfo[] = [];
            let cursor: string | null = null;
            do {
                const page: Json = await server.request('model/list', cursor ? { cursor } : {});
                for (const entry of Array.isArray(page.data) ? page.data as Json[] : []) {
                    const model = CodexAgent.toModel(entry);
                    if (model) models.push(model);
                }
                cursor = typeof page.nextCursor === 'string' && page.nextCursor ? page.nextCursor : null;
            } while (cursor);
            if (!models.length) throw new ProviderError(`${DISPLAY_NAME} did not list any models.`);
            return models;
        } finally {
            await server.close();
        }
    }
    //#endregion

    //#region public
    public readonly id = 'codex';

    public async runTurn(request: AgentTurnRequest): Promise<AgentTurnResult> {
        if (request.signal?.aborted) return { stopReason: 'aborted', resumeId: request.resumeId };
        const reader = new CodexTurnReader(request.onEvent);
        let conversation: Conversation | undefined;
        try {
            conversation = await this.conversationFor(request);
            await this.turn(conversation, request, reader);
            const outcome = reader.outcome!;
            const stopReason = CodexTurnReader.stopReason(outcome);
            return outcome.kind === 'error'
                ? { stopReason, resumeId: conversation.threadId, error: this.describeFailure(outcome.message) }
                : { stopReason, resumeId: conversation.threadId };
        } catch (error) {
            const message = error instanceof ProviderError ? error.message : ErrorCommon.messageOf(error);
            return { stopReason: 'error', resumeId: conversation?.threadId ?? request.resumeId, error: this.describeFailure(message) };
        }
    }

    public async endConversation(resumeId: string): Promise<void> {
        const conversation = CodexAgent.conversations.get(resumeId);
        CodexAgent.conversations.delete(resumeId);
        await conversation?.server.close();
    }
    //#endregion
}
