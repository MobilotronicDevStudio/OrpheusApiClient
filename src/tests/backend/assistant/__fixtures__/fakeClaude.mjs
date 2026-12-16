// A stand-in for the `claude` CLI, run through Node by the tests.
//
// Speaks the parts of Claude Code's stream-json output Orpheus reads, and
// really connects to the MCP endpoint it is given, with the token from its
// environment, the way Claude Code does. What the prompt says picks the
// behaviour: "slow" waits to be stopped, "signed out" fails like a
// signed-out CLI, "crash" exits with an error, anything else lists the
// collections through the MCP endpoint.
import { appendFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const args = process.argv.slice(2);
const out = event => process.stdout.write(JSON.stringify(event) + '\n');
const option = name => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
};

if (process.env.FAKE_CLAUDE_LOG) {
    appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({
        args,
        cwd: process.cwd(),
        hasAnthropicKey: 'ANTHROPIC_API_KEY' in process.env,
        hasToken: !!process.env.ORPHEUS_MCP_TOKEN,
    }) + '\n');
}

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

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;

// Asked for its models: answer the initialize control request, as Claude Code does, and exit.
if (args.includes('--input-format')) {
    const request = JSON.parse(prompt.trim().split(/\r?\n/)[0]);
    out({
        type: 'control_response',
        response: {
            subtype: 'success',
            request_id: request.request_id,
            response: {
                account: { email: 'someone@example.com' },
                models: [
                    { value: 'default', displayName: 'Default (recommended)', description: 'Opus 9 · Best for everyday tasks' },
                    { value: 'haiku', displayName: 'Haiku 9', description: 'Fastest for quick answers' },
                    { value: 'claude-old-1', displayName: 'Old 1', description: 'An older model', overflow: true },
                    { displayName: 'No value, so not a model' },
                ],
            },
        },
    });
    process.exit(0);
}
const session = option('--resume') ?? 'session-1';
out({ type: 'system', subtype: 'init', session_id: session, tools: ['mcp__orpheus__list_collections'], future_field: { anything: true } });

if (prompt === 'slow') {
    await new Promise(resolve => setTimeout(resolve, 30_000));
    process.exit(0);
}
if (prompt === 'crash') {
    process.stderr.write('something broke');
    process.exit(2);
}
if (prompt === 'signed out') {
    out({ type: 'assistant', session_id: session, message: { id: 'm0', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } });
    out({ type: 'result', subtype: 'success', is_error: true, session_id: session, result: 'Not logged in · Please run /login' });
    process.exit(1);
}

// A reply that calls a tool, streamed the way Claude Code streams it.
out({ type: 'stream_event', session_id: session, event: { type: 'message_start', message: { id: 'm1' } } });
out({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Looking. ' } } });
out({ type: 'assistant', session_id: session, message: { id: 'm1', content: [{ type: 'text', text: 'Looking. ' }] } });
out({ type: 'assistant', session_id: session, message: { id: 'm1', content: [{ type: 'tool_use', id: 'call-1', name: 'mcp__orpheus__list_collections', input: {} }] } });
out({ type: 'some_new_event_type', session_id: session });

const config = JSON.parse(option('--mcp-config')).mcpServers.orpheus;
const filledIn = values => Object.fromEntries(Object.entries(values).map(([name, value]) =>
    [name, value.replace(/\$\{(\w+)\}/g, (_, variable) => process.env[variable] ?? '')]));
const client = new Client({ name: 'claude-code', version: '9.9.9' });
await client.connect(config.type === 'stdio'
    ? new StdioClientTransport({ command: config.command, args: config.args, env: filledIn(config.env) })
    : new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: filledIn(config.headers) } }));
const listing = await client.callTool({ name: 'list_collections', arguments: {} });
await client.close();
const text = listing.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
out({ type: 'user', session_id: session, message: { content: [{ type: 'tool_result', tool_use_id: 'call-1', content: [{ type: 'text', text }], is_error: listing.isError === true }] } });

out({ type: 'stream_event', session_id: session, event: { type: 'message_start', message: { id: 'm2' } } });
out({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Done.' } } });
out({ type: 'assistant', session_id: session, message: { id: 'm2', content: [{ type: 'text', text: 'Done.' }] } });
out({
    type: 'result', subtype: 'success', is_error: false, session_id: session, result: 'Done.',
    usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 20 },
});
