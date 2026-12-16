// A stand-in for the `claude` CLI, run through Node by the tests.
//
// Speaks the parts of Claude Code's stream-json output Orpheus reads, and
// really connects to the MCP endpoint it is given, with the token from its
// environment, the way Claude Code does. It takes one user message after
// another until its input closes. What the user says picks the behaviour:
// "slow" waits to be interrupted, "signed out" fails like a signed-out CLI,
// "crash" exits with an error, "what did I say" answers from its memory,
// anything else lists the collections through the MCP endpoint.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const args = process.argv.slice(2);
const out = event => process.stdout.write(JSON.stringify(event) + '\n');
const option = name => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
};

const log = entry => {
    if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ pid: process.pid, ...entry }) + '\n');
};
log({
    kind: 'launch', args, cwd: process.cwd(),
    hasAnthropicKey: 'ANTHROPIC_API_KEY' in process.env,
    hasToken: !!process.env.ORPHEUS_MCP_TOKEN,
});

if (args[0] === '--version') {
    console.log('9.9.9 (Claude Code)');
    process.exit(0);
}
if (args[0] === 'auth') {
    // Like the real CLI: signed out, it still answers, with exit code 1.
    console.log(JSON.stringify({ loggedIn: !process.env.FAKE_CLAUDE_SIGNED_OUT, authMethod: 'claude.ai', email: 'someone@example.com', subscriptionType: 'pro' }));
    if (process.env.FAKE_CLAUDE_SIGNED_OUT) process.exit(1);
    process.exit(0);
}

const MODELS = [
    { value: 'default', displayName: 'Default (recommended)', description: 'Opus 9 · Best for everyday tasks' },
    { value: 'haiku', displayName: 'Haiku 9', description: 'Fastest for quick answers' },
    { value: 'claude-old-1', displayName: 'Old 1', description: 'An older model', overflow: true },
    { displayName: 'No value, so not a model' },
];
const session = 'session-1';
const said = [];
let slow = false;
// After a recap of an earlier conversation, what the user says comes last.
const userWords = text => text.split('</earlier_conversation>\n\n').at(-1);

const event = fields => out({ session_id: session, ...fields });
const result = fields => event({ type: 'result', subtype: 'success', is_error: false, ...fields });
const say = (id, text) => {
    event({ type: 'stream_event', event: { type: 'message_start', message: { id } } });
    event({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
    event({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } });
};

const filledIn = values => Object.fromEntries(Object.entries(values).map(([name, value]) =>
    [name, value.replace(/\$\{(\w+)\}/g, (_, variable) => process.env[variable] ?? '')]));

async function listCollections() {
    const config = JSON.parse(option('--mcp-config')).mcpServers.orpheus;
    const client = new Client({ name: 'claude-code', version: '9.9.9' });
    await client.connect(config.type === 'stdio'
        ? new StdioClientTransport({ command: config.command, args: config.args, env: filledIn(config.env) })
        : new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: filledIn(config.headers) } }));
    const listing = await client.callTool({ name: 'list_collections', arguments: {} });
    await client.close();
    return listing;
}

async function answer(prompt) {
    event({ type: 'system', subtype: 'init', tools: ['mcp__orpheus__list_collections'], future_field: { anything: true } });
    if (prompt === 'slow') {
        slow = true;
        return;
    }
    if (prompt === 'crash') {
        process.stderr.write('something broke');
        process.exit(2);
    }
    if (prompt === 'signed out') {
        event({ type: 'assistant', message: { id: 'm0', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } });
        result({ is_error: true, result: 'Not logged in · Please run /login' });
        return;
    }
    if (prompt === 'what did I say') {
        say('m3', `You said: ${said.at(-1)}`);
        result({});
        return;
    }
    said.push(prompt);

    // A reply that calls a tool, streamed the way Claude Code streams it.
    say('m1', 'Looking. ');
    event({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'call-1', name: 'mcp__orpheus__list_collections', input: {} }] } });
    event({ type: 'some_new_event_type' });
    const listing = await listCollections();
    const text = listing.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call-1', content: [{ type: 'text', text }], is_error: listing.isError === true }] } });
    say('m2', 'Done.');
    result({ result: 'Done.', usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 20 } });
}

function control({ request_id, request }) {
    log({ kind: request.subtype, params: request });
    const response = request.subtype === 'initialize' ? { account: { email: 'someone@example.com' }, models: MODELS } : {};
    out({ type: 'control_response', response: { subtype: 'success', request_id, response } });
    if (request.subtype === 'interrupt' && slow) {
        slow = false;
        result({ subtype: 'error_during_execution', is_error: true });
    }
}

const lines = createInterface({ input: process.stdin });
lines.on('line', line => {
    const message = JSON.parse(line);
    if (message.type === 'control_request') {
        control(message);
        return;
    }
    const [{ text }] = message.message.content;
    log({ kind: 'user', text });
    void answer(userWords(text));
});
lines.on('close', () => {
    log({ kind: 'exit' });
    process.exit(0);
});
