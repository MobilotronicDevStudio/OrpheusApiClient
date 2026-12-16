// A stand-in for the `codex` CLI, run through Node by the tests.
//
// Speaks the parts of Codex's app-server protocol Orpheus uses, and really
// connects to the MCP endpoint it is configured with, with the token from
// the environment variable it is told to read, the way Codex does; or starts
// the stdio server it is configured with, passing on only the variables the
// configuration names. What the
// user says picks the behaviour: "slow" waits to be interrupted, "crash"
// exits, "fail" ends the turn with an error, "what did I say" answers from
// the thread's memory, anything else lists the collections through the MCP
// endpoint.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const args = process.argv.slice(2);
const log = entry => {
    if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ pid: process.pid, ...entry }) + '\n');
};
log({
    kind: 'launch',
    args,
    cwd: process.cwd(),
    hasOpenAiKey: 'OPENAI_API_KEY' in process.env,
    hasToken: !!process.env.ORPHEUS_MCP_TOKEN,
});

if (args[0] === '--version') {
    console.log('codex-cli 9.9.9');
    process.exit(0);
}

if (args[0] === 'mcp') {
    const servers = [{ name: 'node_repl', enabled: true }, { name: 'my-server', enabled: true }];
    if (process.env.FAKE_CODEX_ODD_SERVER) servers.push({ name: 'odd.name', enabled: true });
    console.log(JSON.stringify(servers));
    process.exit(0);
}

const out = message => process.stdout.write(JSON.stringify(message) + '\n');
const notify = (method, params) => out({ method, params });

/** Orpheus's server, as configured with `-c mcp_servers.orpheus={...}`. */
function orpheusServer() {
    const setting = args.find(arg => arg.startsWith('mcp_servers.orpheus='));
    if (!setting) return undefined;
    const command = setting.match(/command=("(?:[^"\\]|\\.)*")/);
    if (command) {
        const named = JSON.parse(setting.match(/env_vars=(\[[^\]]*\])/)[1]);
        const fixed = [...setting.match(/[{,]env=\{([^}]*)\}/)[1].matchAll(/(\w+)=("[^"]*")/g)].map(([, name, value]) => [name, JSON.parse(value)]);
        return new StdioClientTransport({
            command: JSON.parse(command[1]),
            args: JSON.parse(setting.match(/args=(\[[^\]]*\])/)[1]),
            env: Object.fromEntries([...named.filter(name => name in process.env).map(name => [name, process.env[name]]), ...fixed]),
        });
    }
    const tokenVariable = setting.match(/bearer_token_env_var="([^"]+)"/)[1];
    return new StreamableHTTPClientTransport(new URL(setting.match(/url="([^"]+)"/)[1]), {
        requestInit: { headers: { Authorization: `Bearer ${process.env[tokenVariable] ?? ''}` } },
    });
}

const threads = new Map();
// After a recap of an earlier conversation, what the user says comes last.
const userWords = text => text.split('</earlier_conversation>\n\n').at(-1);
let turns = 0;
let slowTurn = null;

async function runTurn(threadId, turnId, text) {
    const thread = threads.get(threadId);
    notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress' } });
    // Someone else's turn, and a notification nobody knows: both to be ignored.
    notify('item/agentMessage/delta', { threadId, turnId: 'another-turn', itemId: 'x', delta: 'not ours' });
    notify('some/futureNotification', { threadId, turnId, anything: true });

    if (text === 'crash') {
        log({ kind: 'exit' });
        process.exit(3);
    }
    if (text === 'slow') {
        slowTurn = { threadId, turnId };
        return;
    }
    if (text === 'fail') {
        notify('error', { threadId, turnId, willRetry: true, error: { message: 'retrying' } });
        notify('error', { threadId, turnId, willRetry: false, error: { message: 'The model is overloaded.' } });
        notify('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: null } });
        return;
    }
    if (text === 'what did I say') {
        const answer = `You said: ${thread.said.at(-1)}`;
        notify('item/agentMessage/delta', { threadId, turnId, itemId: 'm1', delta: answer });
        notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'm1', text: answer } });
        notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } });
        return;
    }
    thread.said.push(text);

    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'm1', delta: 'Looking. ' });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'm1', text: 'Looking. ' } });
    // Codex asking for an approval: Orpheus must decline, never leave it waiting.
    out({ id: 'approval-1', method: 'item/commandExecution/requestApproval', params: { threadId, turnId } });

    const call = { type: 'mcpToolCall', id: 'call-1', server: 'orpheus', tool: 'list_collections', arguments: {}, status: 'inProgress' };
    notify('item/started', { threadId, turnId, item: call });
    const client = new Client({ name: 'codex', version: '9.9.9' });
    await client.connect(orpheusServer());
    const listing = await client.callTool({ name: 'list_collections', arguments: {} });
    await client.close();
    notify('item/completed', {
        threadId, turnId,
        item: { ...call, status: 'completed', result: { content: listing.content, structuredContent: null } },
    });

    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'm2', delta: 'Done.' });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'm2', text: 'Done.' } });
    notify('thread/tokenUsage/updated', {
        threadId, turnId,
        tokenUsage: {
            total: { inputTokens: 999, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 999 },
            last: { inputTokens: 115, cachedInputTokens: 100, cacheWriteInputTokens: 5, outputTokens: 20 },
        },
    });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } });
}

async function handle(message) {
    const { id, method, params } = message;
    if (!method) {
        log({ kind: 'reply', id, error: message.error?.message });
        return;
    }
    switch (method) {
        case 'initialize':
            out({ id, result: { userAgent: 'codex', codexHome: 'C:\\fake' } });
            break;
        case 'initialized':
            break;
        case 'account/read':
            out({
                id,
                result: process.env.FAKE_CODEX_SIGNED_OUT
                    ? { account: null, requiresOpenaiAuth: true }
                    : { account: { type: 'chatgpt', email: 'someone@example.com', planType: 'plus' }, userId: 'user-secret', requiresOpenaiAuth: true },
            });
            break;
        case 'model/list':
            out({
                id,
                result: params.cursor
                    ? { data: [{ id: 'gpt-9-luna', model: 'gpt-9-luna', displayName: 'GPT-9 Luna', description: 'Fast and light', hidden: false }], nextCursor: null }
                    : {
                        data: [
                            { id: 'gpt-9-sol', model: 'gpt-9-sol', displayName: 'GPT-9 Sol', description: 'For everyday work', isDefault: true, hidden: false },
                            { id: 'internal-review', model: 'internal-review', displayName: 'Internal', hidden: true },
                        ],
                        nextCursor: 'page-2',
                    },
            });
            break;
        case 'thread/start': {
            log({ kind: 'thread/start', params });
            const threadId = `thread-${threads.size + 1}`;
            threads.set(threadId, { said: [] });
            out({ id, result: { thread: { id: threadId } } });
            break;
        }
        case 'turn/start': {
            log({ kind: 'turn/start', params });
            const turnId = `turn-${++turns}`;
            if (params.input[0].text === 'burst') {
                // The reply and the whole turn in one write, so they arrive in one read,
                // as they can on Linux.
                const threadId = params.threadId;
                process.stdout.write([
                    { id, result: { turn: { id: turnId, status: 'inProgress' } } },
                    { method: 'item/agentMessage/delta', params: { threadId, turnId: 'another-turn', itemId: 'x', delta: 'not ours' } },
                    { method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'm', delta: 'All at once.' } },
                    { method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: 'm', text: 'All at once.' } } },
                    { method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } },
                ].map(message => JSON.stringify(message) + '\n').join(''));
                break;
            }
            out({ id, result: { turn: { id: turnId, status: 'inProgress' } } });
            await runTurn(params.threadId, turnId, params.input[0].text);
            break;
        }
        case 'turn/interrupt':
            log({ kind: 'turn/interrupt', params });
            out({ id, result: {} });
            if (slowTurn) notify('turn/completed', { threadId: slowTurn.threadId, turn: { id: slowTurn.turnId, status: 'interrupted' } });
            slowTurn = null;
            break;
        default:
            out({ id, error: { code: -32601, message: `unknown method ${method}` } });
    }
}

const lines = createInterface({ input: process.stdin });
lines.on('line', line => {
    if (line.trim()) void handle(JSON.parse(line));
});
lines.on('close', () => {
    log({ kind: 'exit' });
    process.exit(0);
});
