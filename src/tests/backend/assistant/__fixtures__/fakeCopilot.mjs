// A stand-in for the `copilot` CLI, run through Node by the tests.
//
// Speaks the parts of the Agent Client Protocol Orpheus uses, and really
// connects to the MCP server the session is given, over HTTP or by starting
// it. What the user says picks the behaviour: "slow" waits to be cancelled,
// "crash" exits, "what did I say" answers from the session's memory, anything
// else asks for a permission and lists the collections through the server.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const args = process.argv.slice(2);
const log = entry => {
    if (process.env.FAKE_COPILOT_LOG) appendFileSync(process.env.FAKE_COPILOT_LOG, JSON.stringify({ pid: process.pid, ...entry }) + '\n');
};
log({
    kind: 'launch', args, cwd: process.cwd(),
    hasProvider: 'COPILOT_PROVIDER_BASE_URL' in process.env,
    pluginDirOnly: process.env.COPILOT_PLUGIN_DIR_ONLY,
});

if (args[0] === '--version') {
    console.log("GitHub Copilot CLI 9.9.9.\nRun 'copilot update' to check for updates.");
    process.exit(0);
}
if (args[0] === 'mcp') {
    console.log(JSON.stringify({ mcpServers: { 'my server': { type: 'http', url: 'https://example.com', source: 'user' } } }));
    process.exit(0);
}

const out = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const sessionId = 'session-1';
const update = fields => out({ method: 'session/update', params: { sessionId, update: fields } });
const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });

let server;
let slow = null;
// After a recap of an earlier conversation, what the user says comes last.
const userWords = text => text.split('</earlier_conversation>\n\n').at(-1);
const said = [];

function transport() {
    if (server.type === 'http') {
        const headers = Object.fromEntries(server.headers.map(({ name, value }) => [name, value]));
        return new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } });
    }
    return new StdioClientTransport({ command: server.command, args: server.args, env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])) });
}

async function prompt(id, text) {
    if (text === 'crash') process.exit(3);
    if (text === 'slow') {
        slow = id;
        return;
    }
    if (text === 'what did I say') {
        say(`You said: ${said.at(-1)}`);
        out({ id, result: { stopReason: 'end_turn' } });
        return;
    }
    said.push(text);
    // Someone else's session, and an update nobody knows: both to be ignored.
    out({ method: 'session/update', params: { sessionId: 'another', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'not ours' } } } });
    update({ sessionUpdate: 'some_future_update', anything: true });
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Hm.' } });
    say('Looking');
    say('. ');
    out({
        id: 'permission-1', method: 'session/request_permission',
        params: { sessionId, toolCall: { toolCallId: 'shell-1', kind: 'execute' }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] },
    });

    const toolCallId = 'call-1';
    update({ sessionUpdate: 'tool_call', toolCallId, title: `${server.name}-list_collections`, kind: 'read', status: 'pending', rawInput: {} });
    const client = new Client({ name: 'copilot', version: '9.9.9' });
    await client.connect(transport());
    const listing = await client.callTool({ name: 'list_collections', arguments: {} });
    await client.close();
    update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress' });
    update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: listing.content.map(content => ({ type: 'content', content })) });

    say('Done.');
    out({ id, result: { stopReason: 'end_turn', usage: { inputTokens: 115, outputTokens: 20, cachedReadTokens: 100, cachedWriteTokens: 5 } } });
}

function handle({ id, method, params, result }) {
    switch (method) {
        case undefined:
            log({ kind: 'reply', id, result });
            break;
        case 'initialize':
            out({ id, result: { protocolVersion: 1, agentInfo: { name: 'Copilot', version: '9.9.9' } } });
            break;
        case 'session/new':
            log({ kind: method, params });
            if (process.env.FAKE_COPILOT_SIGNED_OUT) {
                out({ id, error: { code: -32000, message: 'Authentication required' } });
                break;
            }
            [server] = params.mcpServers;
            out({
                id,
                result: {
                    sessionId,
                    models: {
                        currentModelId: 'auto',
                        availableModels: [
                            { modelId: 'auto', name: 'Auto', description: 'Let Copilot pick the best model' },
                            { modelId: 'auto', name: 'Auto', _meta: { copilotUsage: '1x' } },
                            { modelId: 'gpt-9-luna', name: 'GPT-9 Luna', _meta: { copilotUsage: '0.3x' } },
                        ],
                    },
                },
            });
            break;
        case 'session/load':
            out({ id, error: process.env.FAKE_COPILOT_SIGNED_OUT ? { code: -32000, message: 'Authentication required' } : { code: -32002, message: 'Resource not found' } });
            break;
        case 'session/set_config_option':
            log({ kind: method, params });
            out({ id, result: {} });
            break;
        case 'session/prompt':
            log({ kind: method, params });
            void prompt(id, userWords(params.prompt.at(-1).text));
            break;
        case 'session/cancel':
            log({ kind: method, params });
            if (slow !== null) say('Info: Operation cancelled by user');
            if (slow !== null) out({ id: slow, result: { stopReason: 'cancelled' } });
            slow = null;
            break;
        default:
            if (id !== undefined) out({ id, error: { code: -32601, message: `unknown method ${method}` } });
    }
}

const lines = createInterface({ input: process.stdin });
lines.on('line', line => { if (line.trim()) handle(JSON.parse(line)); });
lines.on('close', () => {
    log({ kind: 'exit' });
    process.exit(0);
});
