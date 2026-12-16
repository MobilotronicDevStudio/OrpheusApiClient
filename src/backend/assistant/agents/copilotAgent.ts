/**
 * The assistant backend that runs the user's own installed GitHub Copilot
 * CLI, signed in with their own Copilot plan.
 *
 * Orpheus only starts the CLI and talks to it. It never reads Copilot's
 * credentials, never signs in for the user, and never calls GitHub with
 * anything Copilot holds.
 *
 * Orpheus speaks the Agent Client Protocol (`copilot --acp`), the one Copilot
 * offers to editors. Each conversation gets its own process, which ends with
 * the conversation.
 *
 * The model is offered only the tools of Orpheus's MCP server, through
 * Copilot's own allowlist, and anything else Copilot asks permission for is
 * refused. The tool rules (sanitizing, run approvals, change proposals)
 * therefore hold exactly as in the in-app loop.
 */
import type { AgentMcpAccess, AgentTurnRequest, AgentTurnResult } from '../../../shared/assistant/llm/agentBackend';
import { ProviderError, type ModelInfo } from '../../../shared/assistant/llm/chatProvider';
import { ErrorCommon } from '../../../shared/common/errorCommon';
import { CliAgent, type CliSignIn } from './cliAgent';
import { CliCommon } from './cliCommon';
import { MCP_TOKEN_VARIABLE, type CliHost, type McpConnection } from './cliHost';
import { JsonRpcError, JsonRpcProcess, type Json } from './jsonRpcProcess';
import { CopilotConversation } from './copilotConversation';
import { COPILOT_ORPHEUS_SERVER, CopilotTurnReader } from './copilotTurnReader';
import type { RunningConversations } from './runningConversations';

const DISPLAY_NAME = 'Copilot';

/**
 * The oldest version checked to support the protocol and flags used here.
 * Older releases may work, but untested ones are refused rather than half-working.
 */
export const COPILOT_MINIMUM_VERSION = '1.0.128';

/**
 * Removed from Copilot's environment: a model provider of the user's own,
 * which would be billed instead of the plan they chose this backend for, and
 * a switch that approves every tool.
 */
const REMOVED_VARIABLES = ['COPILOT_PROVIDER_BASE_URL', 'COPILOT_ALLOW_ALL'];

/** Keeps the session clear of the user's plugins, and its tools to Orpheus's own. */
const ADDED_VARIABLES = { COPILOT_PLUGIN_DIR_ONLY: 'true' };
const ISOLATION_ARGS = [
    '--acp',
    // The allowlist: the model sees no shell, file, web, memory or subagent tools.
    `--available-tools=${COPILOT_ORPHEUS_SERVER}`,
    // Orpheus asks the user itself, inside its tools, so Copilot needn't.
    `--allow-tool=${COPILOT_ORPHEUS_SERVER}`,
    '--disable-builtin-mcps',
    '--no-custom-instructions',
    '--no-ask-user',
    '--no-auto-update',
    // Copilot saves its conversations on this computer; they needn't go to the user's GitHub account too.
    '--sync-session=off',
];

/** The protocol's error code for a CLI that isn't signed in. */
const AUTHENTICATION_REQUIRED = -32000;

/** Its error code for a session that doesn't exist. */
const NOT_FOUND = -32002;

/** No session has this id. */
const NO_SESSION = '00000000-0000-0000-0000-000000000000';

export class CopilotAgent extends CliAgent {
    //#region private
    private readonly conversations: RunningConversations<CopilotConversation>;

    /** Refuses whatever Copilot asks permission for: Orpheus's own tools are allowed already. */
    private static refuse(method: string, params: Json): Json | undefined {
        if (method !== 'session/request_permission') return undefined;
        const options = Array.isArray(params.options) ? params.options as Json[] : [];
        const reject = options.find(option => option.kind === 'reject_once');
        return { outcome: reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' } };
    }

    /**
     * Turns off each of the user's own MCP servers, so none is started for
     * nothing. Only their names are read.
     */
    private async userMcpServerArgs(): Promise<string[]> {
        const { executable, args, env } = await this.launch(['mcp', 'list', '--json']);
        try {
            const listed = JSON.parse(await CliCommon.capture(executable, args, env)) as { mcpServers?: Json };
            return Object.keys(listed.mcpServers ?? {}).map(name => `--disable-mcp-server=${name}`);
        } catch {
            throw new ProviderError(`${DISPLAY_NAME} couldn't list its MCP servers, so Orpheus can't make sure only its own tools are used.`);
        }
    }

    /** Orpheus's server as the protocol describes one. It travels over stdin, so it may hold the token. */
    private static orpheusServer(connection: McpConnection, token: string): Json {
        if (connection.kind === 'http') {
            return { type: 'http', name: COPILOT_ORPHEUS_SERVER, url: connection.url, headers: [{ name: 'Authorization', value: `Bearer ${token}` }] };
        }
        const env = Object.entries({ ...connection.env, [MCP_TOKEN_VARIABLE]: token }).map(([name, value]) => ({ name, value }));
        return { name: COPILOT_ORPHEUS_SERVER, command: connection.command, args: connection.args, env };
    }

    private async open(): Promise<JsonRpcProcess> {
        const args = [...ISOLATION_ARGS, ...await this.userMcpServerArgs()];
        const process = new JsonRpcProcess({
            displayName: DISPLAY_NAME,
            marked: true,
            answer: CopilotAgent.refuse,
            ...await this.launch(args, { inWorkDir: true, remove: REMOVED_VARIABLES, add: ADDED_VARIABLES }),
        });
        process.start();
        try {
            await process.request('initialize', {
                protocolVersion: 1,
                // A person is at the other end of this chat, as in an editor.
                clientCapabilities: { _meta: { 'github.com/copilot': { interactive: true } } },
                clientInfo: { name: 'orpheus_api', title: 'Orpheus API', version: '1' },
            });
            return process;
        } catch (error) {
            await process.close();
            throw error;
        }
    }

    /** @throws ProviderError when Copilot isn't signed in, or can't start a session. */
    private async startSession(process: JsonRpcProcess, mcp?: AgentMcpAccess): Promise<Json> {
        const mcpServers = mcp ? [CopilotAgent.orpheusServer(await this.host.connect(mcp), mcp.token)] : [];
        try {
            return await process.request('session/new', { cwd: await this.host.workDir(), mcpServers });
        } catch (error) {
            throw CopilotAgent.isSignedOut(error) ? this.notSignedIn() : error;
        }
    }

    private static isSignedOut(error: unknown): boolean {
        return error instanceof JsonRpcError && error.code === AUTHENTICATION_REQUIRED && /authenticat/i.test(error.message);
    }

    private static toModel(entry: Json): ModelInfo | null {
        const id = typeof entry.modelId === 'string' ? entry.modelId : '';
        if (!id) return null;
        const usage = (entry._meta as Json | null | undefined)?.copilotUsage;
        return {
            id,
            ...(typeof entry.name === 'string' ? { displayName: entry.name } : {}),
            ...(typeof usage === 'string' ? { details: usage } : {}),
            supportsTools: true,
            cost: 'subscription',
        };
    }

    /** The conversation to continue, or a new one when there is none or it can't go on. */
    private async conversationFor(request: AgentTurnRequest): Promise<CopilotConversation> {
        const existing = request.resumeId ? await this.conversations.resume(request.resumeId, request.mcp.url) : undefined;
        if (existing) return existing;

        const process = await this.open();
        try {
            const session = await this.startSession(process, request.mcp);
            if (typeof session.sessionId !== 'string') throw new ProviderError(`${DISPLAY_NAME} didn't start a conversation.`);
            const model = (session.models as Json | undefined)?.currentModelId;
            const conversation = new CopilotConversation({
                process, sessionId: session.sessionId, mcpUrl: request.mcp.url, model: typeof model === 'string' ? model : '',
            });
            this.conversations.add(conversation.sessionId, conversation);
            return conversation;
        } catch (error) {
            await process.close();
            throw error;
        }
    }

    private static result(stopReason: unknown, resumeId: string): AgentTurnResult {
        switch (stopReason) {
            case 'end_turn':
                return { stopReason: 'end', resumeId };
            case 'cancelled':
                return { stopReason: 'aborted', resumeId };
            case 'max_turn_requests':
                return { stopReason: 'max-rounds', resumeId, error: `${DISPLAY_NAME} stopped after its maximum number of steps. Ask it to continue if needed.` };
            case 'refusal':
                return { stopReason: 'error', resumeId, error: `${DISPLAY_NAME} declined to answer.` };
            default:
                return { stopReason: 'error', resumeId, error: `${DISPLAY_NAME} stopped before finishing its reply.` };
        }
    }
    //#endregion

    //#region protected
    protected readonly displayName = DISPLAY_NAME;
    protected readonly minimumVersion = COPILOT_MINIMUM_VERSION;
    protected readonly installFolders: string[] = [];

    /** `copilot --version` prints "GitHub Copilot CLI 1.0.128." and a hint to update. */
    protected versionOf(output: string): string {
        return output.match(/\d+\.\d+\.\d+/)?.[0] ?? '';
    }

    /**
     * Copilot has no request for this, but signed out it refuses to look for a
     * session at all. Starting one would tell too, and leave it in the user's
     * Copilot folder. It doesn't say on which plan.
     */
    protected async checkSignIn(): Promise<CliSignIn> {
        const process = await this.open();
        try {
            await process.request('session/load', { sessionId: NO_SESSION, cwd: await this.host.workDir(), mcpServers: [] });
            return { signedIn: true };
        } catch (error) {
            if (CopilotAgent.isSignedOut(error)) return { signedIn: false };
            if (error instanceof JsonRpcError && error.code === NOT_FOUND) return { signedIn: true };
            throw error;
        } finally {
            await process.close();
        }
    }

    /** Asks Copilot for the models the user's plan offers, without sending a message. */
    protected async fetchModels(): Promise<ModelInfo[]> {
        const process = await this.open();
        try {
            const session = await this.startSession(process);
            const listed = (session.models as Json | undefined)?.availableModels;
            const models = new Map<string, ModelInfo>();
            for (const entry of Array.isArray(listed) ? listed as Json[] : []) {
                const model = CopilotAgent.toModel(entry);
                // Copilot can list "auto" twice.
                if (model && !models.has(model.id)) models.set(model.id, model);
            }
            if (!models.size) throw new ProviderError(`${DISPLAY_NAME} did not list any models.`);
            return [...models.values()];
        } finally {
            await process.close();
        }
    }
    //#endregion

    //#region constructor
    constructor(host: CliHost, conversations: RunningConversations<CopilotConversation>) {
        super(host);
        this.conversations = conversations;
    }
    //#endregion

    //#region public
    public readonly id = 'copilot';

    public async runTurn(request: AgentTurnRequest): Promise<AgentTurnResult> {
        if (request.signal?.aborted) return { stopReason: 'aborted', resumeId: request.resumeId };
        let conversation: CopilotConversation | undefined;
        try {
            conversation = await this.conversationFor(request);
            const stopReason = await conversation.turn(request, new CopilotTurnReader(request.onEvent));
            return CopilotAgent.result(stopReason, conversation.sessionId);
        } catch (error) {
            const resumeId = conversation?.sessionId ?? request.resumeId;
            if (request.signal?.aborted) return { stopReason: 'aborted', resumeId };
            const message = ErrorCommon.messageOf(error);
            return { stopReason: 'error', resumeId, error: message.startsWith(DISPLAY_NAME) ? message : `${DISPLAY_NAME}: ${message}` };
        }
    }

    public async endConversation(resumeId: string): Promise<void> {
        await this.conversations.end(resumeId);
    }
    //#endregion
}
