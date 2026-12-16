/** The bridge as the CLI runs it: a separate program, between a real MCP client and the real endpoint. */
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest'
import { spawn } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ExternalMcpEndpoint, generateToken } from '@/backend/assistant/externalMcpEndpoint'
import { fixtureServer } from './__fixtures__/fixtureServer'

const token = generateToken()
let endpoint: ExternalMcpEndpoint

beforeEach(async () => {
  endpoint = new ExternalMcpEndpoint({ port: 0, token, createServer: () => fixtureServer({ mode: 'allowAll' }).server })
  await endpoint.start()
})

afterEach(() => endpoint.stop())

function transport(bearer = token) {
  return new StdioClientTransport({ command: process.execPath, args: [inject('mcpBridgePath'), endpoint.url], env: { ORPHEUS_MCP_TOKEN: bearer } })
}

/** Starts the bridge and writes one message to it; resolves with its first line, then closes its input. */
function firstReply(message: object): Promise<{ reply: unknown; exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [inject('mcpBridgePath'), endpoint.url], { env: { ...process.env, ORPHEUS_MCP_TOKEN: token }, stdio: ['pipe', 'pipe', 'ignore'] })
    let output = ''
    child.on('error', reject)
    child.stdout.on('data', chunk => {
      output += chunk
      if (output.includes('\n')) child.stdin.end()
    })
    child.on('close', exitCode => resolve({ reply: JSON.parse(output), exitCode }))
    child.stdin.write(`${JSON.stringify(message)}\n`)
  })
}

describe('McpBridge', () => {
  it('carries tool calls to the endpoint, and ends its session when the client leaves', async () => {
    const client = new Client({ name: 'codex', version: '1' })
    await client.connect(transport())
    const listing = await client.callTool({ name: 'list_collections', arguments: {} })
    expect(JSON.parse((listing.content as { text: string }[])[0].text).collections[0].name).toBe('Shop')
    expect(endpoint.sessionCount).toBe(1)

    await client.close()
    await expect.poll(() => endpoint.sessionCount).toBe(0)
  })

  it('gets no further than any client without the right token', async () => {
    const client = new Client({ name: 'codex', version: '1' })
    await expect(client.connect(transport('wrong'))).rejects.toThrow(/access token/)
    expect(endpoint.sessionCount).toBe(0)
  })

  it('answers a request the endpoint refuses, so the CLI never waits, and exits with its input', async () => {
    // Codex probes with this before it initializes.
    const { reply, exitCode } = await firstReply({ jsonrpc: '2.0', id: 7, method: 'server/discover' })
    expect(reply).toMatchObject({ id: 7, error: { message: expect.stringContaining('initialize') } })
    expect(exitCode).toBe(0)
  })
})
