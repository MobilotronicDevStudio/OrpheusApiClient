import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { LONG_BRIDGE_TIMEOUT_MS, type BridgeCaller } from '../../../shared/assistant/stateBridgeClient';
import type { ApprovalRequest, BridgeOpName, BridgeOps } from '../../../shared/assistant/stateBridgeProtocol';
import { Sanitizer, type SecretValue } from '../../../shared/assistant/sanitizer';
import type { BodyStore } from '../../../shared/assistant/responseShaper';
import type { ApprovalMode } from '../../../shared/assistant/assistantSettings';
import type { ScriptSyntaxChecker } from '../../../shared/scripting/scriptContext';
import { ErrorCommon } from '../../../shared/common/errorCommon';
import { ModelViews } from './modelViews';
import { RequestIds } from './requestIds';

const SECRETS_UNAVAILABLE =
    'The result was withheld because Orpheus could not check it for secrets. Try again; if it keeps happening, the app may be busy.';

class SecretsUnavailable extends Error {}

/** Serializes a value for the model. Compact: tokens cost money. */
function text(value: unknown): CallToolResult {
    return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] };
}

function failure(message: string): CallToolResult {
    return { isError: true, content: [{ type: 'text', text: message }] };
}

export interface ToolSecrets {
    /** Cleans with every secret the app held when the tool started. */
    readonly sanitizer: Sanitizer;
    /**
     * Cleans with those and any the tool's own run created: a token a login
     * returned, a variable a script set. A tool that runs something calls it
     * before shaping the result, so nothing is clipped before the new secrets
     * are known.
     */
    afterRun(): Promise<Sanitizer>;
}

export type ToolBody<A> = (args: A, secrets: ToolSecrets) => Promise<unknown>;

export interface ToolContextOptions {
    server: McpServer;
    bridge: BridgeCaller;
    /** Checks the scripts a tool is asked to save. */
    scripts: ScriptSyntaxChecker;
    /** Read on every call, so a settings change applies immediately. */
    approvalMode: () => ApprovalMode;
    /** Bodies kept for `read_body`; one store per conversation. */
    bodies: BodyStore;
    /** Overrides the name the connecting client gives. */
    clientName?: string;
}

export class ToolContext {
    //#region private
    private readonly approvalMode: () => ApprovalMode;
    private readonly clientNameOverride: string | undefined;

    /** Fetches the app's secrets now, failing closed. */
    private async fetchSecrets(): Promise<SecretValue[] | undefined> {
        return this.bridge.call('secrets', {}).catch(() => undefined);
    }
    //#endregion

    //#region constructor
    constructor(options: ToolContextOptions) {
        this.server = options.server;
        this.bridge = options.bridge;
        this.scripts = options.scripts;
        this.approvalMode = options.approvalMode;
        this.bodies = options.bodies;
        this.clientNameOverride = options.clientName;
        this.views = new ModelViews({ ids: this.ids, bodies: this.bodies });
    }
    //#endregion

    //#region public
    public readonly server: McpServer;
    public readonly bridge: BridgeCaller;
    public readonly scripts: ScriptSyntaxChecker;
    public readonly bodies: BodyStore;
    public readonly ids = new RequestIds();
    public readonly views: ModelViews;

    /**
     * Wraps a tool's body: fetches the current secrets, runs the body, and
     * sanitizes whatever comes out, result or error, against the secrets from
     * before the body ran and from after. When the secrets can't be fetched,
     * nothing from the body is returned.
     */
    public guarded<A>(body: ToolBody<A>): (args: A) => Promise<CallToolResult> {
        return async (args: A): Promise<CallToolResult> => {
            let before: SecretValue[] | undefined;
            const afterRun = async () => {
                const after = await this.fetchSecrets();
                if (!before || !after) throw new SecretsUnavailable();
                return new Sanitizer([...before, ...after]);
            };
            try {
                before = await this.bridge.call('secrets', {});
                const result = await body(args, { sanitizer: new Sanitizer(before), afterRun });
                const serialized = typeof result === 'string' ? result : JSON.stringify(result);
                return text((await afterRun()).sanitizeText(serialized));
            } catch (error) {
                if (error instanceof SecretsUnavailable) return failure(SECRETS_UNAVAILABLE);
                try {
                    return failure((await afterRun()).sanitizeText(ErrorCommon.messageOf(error)));
                } catch {
                    return failure(SECRETS_UNAVAILABLE);
                }
            }
        };
    }

    /**
     * Asks the user to approve a run, unless they chose to allow every run
     * and the run isn't one that always asks. An unanswered or failed prompt
     * counts as a refusal, never as consent.
     *
     * @throws When the user declined.
     */
    public async approve(approval: ApprovalRequest, options: { always?: boolean } = {}): Promise<void> {
        if (this.approvalMode() === 'allowAll' && !options.always) return;
        const approved = await this.callUser('requestApproval', approval).catch(() => false);
        if (!approved) {
            throw new Error('The user declined this run. Do not retry it unless they ask you to.');
        }
    }

    /** Whether a change applies at once, without the user accepting it first. */
    public autoApply(): boolean {
        return this.approvalMode() === 'allowAll';
    }

    /** Who is calling: the in-app chat, or the name an external client gave. */
    public clientName(): string {
        return this.clientNameOverride ?? this.server.server.getClientVersion()?.name ?? 'an MCP client';
    }

    /**
     * Calls the app for something that may wait on the user, a run or a
     * proposal, with the long timeout that allows.
     */
    public callUser<K extends BridgeOpName>(op: K, args: BridgeOps[K]['args']): Promise<BridgeOps[K]['result']> {
        return this.bridge.call(op, args, { timeoutMs: LONG_BRIDGE_TIMEOUT_MS });
    }
    //#endregion
}
