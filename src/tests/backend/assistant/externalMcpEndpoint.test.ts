/**
 * The external endpoint over real HTTP: a real MCP client gets in with the
 * token; everything else (no token, wrong token, a web page, a rebound
 * hostname) is turned away before reaching the MCP server.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { request } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ExternalMcpEndpoint, generateToken } from '@/backend/assistant/externalMcpEndpoint'
import { fixtureServer } from './__fixtures__/fixtureServer'
import { PLANTED_SECRETS } from '../../shared/assistant/__fixtures__/workspace'

const endpoints: ExternalMcpEndpoint[] = []
const clients: Client[] = []

afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close().catch(() => {})))
  await Promise.all(endpoints.splice(0).map(e => e.stop()))
})

async function startEndpoint(token = generateToken()) {
  const endpoint = new ExternalMcpEndpoint({ port: 0, token, createServer: () => fixtureServer({ mode: 'allowAll' }).server })
  await endpoint.start()
  endpoints.push(endpoint)
  return { endpoint, token }
}

async function connectClient(url: string, token: string) {
  const client = new Client({ name: 'external-test', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }))
  clients.push(client)
  return client
}

/** A raw HTTP request, with full control over headers the client would set. */
function raw(port: number, headers: Record<string, string>, path = '/mcp'): Promise<{ status: number; body: string }> {
  const payload = JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } },
  })
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, path, method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    }, res => {
      let body = ''
      res.on('data', c => { body += c })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.end(payload)
  })
}

describe('ExternalMcpEndpoint', () => {
  it('serves the tools to a real MCP client holding the token, sanitized as ever', async () => {
    const { endpoint, token } = await startEndpoint()
    const client = await connectClient(endpoint.url, token)

    const { tools } = await client.listTools()
    expect(tools.map(t => t.name)).toContain('run_request')

    const listing = await client.callTool({ name: 'list_collections', arguments: {} })
    const text = (listing.content as { text: string }[])[0].text
    expect(JSON.parse(text).collections[0].name).toBe('Shop')

    const orders = JSON.parse(text).collections[0].folders[0].requests[0].id
    const run = await client.callTool({ name: 'run_request', arguments: { requestId: orders } })
    const runText = (run.content as { text: string }[])[0].text
    expect(JSON.parse(runText).status).toBe(200)
    for (const secret of PLANTED_SECRETS) expect(text + runText).not.toContain(secret)
  })

  it('keeps each client session separate', async () => {
    const { endpoint, token } = await startEndpoint()
    const a = await connectClient(endpoint.url, token)
    const b = await connectClient(endpoint.url, token)
    await a.callTool({ name: 'list_collections', arguments: {} })
    await b.callTool({ name: 'list_collections', arguments: {} })
    expect(endpoint.sessionCount).toBe(2)
  })

  it('rejects a missing or wrong token', async () => {
    const { endpoint } = await startEndpoint()
    const host = `127.0.0.1:${endpoint.port}`

    expect((await raw(endpoint.port, { Host: host })).status).toBe(401)
    expect((await raw(endpoint.port, { Host: host, Authorization: 'Bearer wrong' })).status).toBe(401)
    await expect(connectClient(endpoint.url, 'not-the-token')).rejects.toThrow()
  })

  it('rejects requests from web pages, even with the token', async () => {
    const { endpoint, token } = await startEndpoint()
    const result = await raw(endpoint.port, {
      Host: `127.0.0.1:${endpoint.port}`, Authorization: `Bearer ${token}`, Origin: 'https://evil.example',
    })
    expect(result.status).toBe(403)
  })

  it('rejects a request addressed to another hostname (DNS rebinding)', async () => {
    const { endpoint, token } = await startEndpoint()
    const result = await raw(endpoint.port, { Host: `evil.example:${endpoint.port}`, Authorization: `Bearer ${token}` })
    expect(result.status).toBe(403)
  })

  it('answers only on /mcp', async () => {
    const { endpoint, token } = await startEndpoint()
    const result = await raw(endpoint.port, { Host: `127.0.0.1:${endpoint.port}`, Authorization: `Bearer ${token}` }, '/')
    expect(result.status).toBe(404)
  })

  it('refuses requests for an unknown session', async () => {
    const { endpoint, token } = await startEndpoint()
    const result = await raw(endpoint.port, {
      Host: `127.0.0.1:${endpoint.port}`, Authorization: `Bearer ${token}`, 'mcp-session-id': 'made-up',
    })
    expect(result.status).toBe(404)
  })

  it('reports a port already in use in words', async () => {
    const { endpoint } = await startEndpoint()
    const second = new ExternalMcpEndpoint({ port: endpoint.port, token: 't', createServer: () => fixtureServer().server })
    await expect(second.start()).rejects.toThrow(/already in use/)
  })

  it('stops listening when stopped', async () => {
    const { endpoint } = await startEndpoint()
    const port = endpoint.port
    await endpoint.stop()
    await expect(raw(port, { Host: `127.0.0.1:${port}` })).rejects.toThrow()
  })
})
