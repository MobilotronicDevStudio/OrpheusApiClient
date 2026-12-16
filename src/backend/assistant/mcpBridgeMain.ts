/** The bridge as a program: `mcpBridgeMain <endpoint url>`, with the token in the environment. */
import { McpBridge } from './mcpBridge';
import { MCP_TOKEN_VARIABLE } from './agents/cliHost';

const url = process.argv[2];
const token = process.env[MCP_TOKEN_VARIABLE];

if (!url || !token) {
    process.stderr.write(`Usage: mcpBridgeMain <url>, with the endpoint's token in ${MCP_TOKEN_VARIABLE}.\n`);
    process.exit(2);
}

// Ends on its own once the relay stops: exiting outright while a connection closes crashes Node on Windows.
new McpBridge({ url, token, input: process.stdin, output: process.stdout }).run().catch(error => {
    process.stderr.write(`${error}\n`);
    process.exitCode = 1;
});
