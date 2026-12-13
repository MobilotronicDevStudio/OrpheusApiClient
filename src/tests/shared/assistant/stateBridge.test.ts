import { afterEach, describe, expect, it, vi } from 'vitest'
import { StateBridgeClient } from '@shared/assistant/stateBridgeClient'
import { collectAppSecrets } from '@shared/assistant/secretCollector'
import { RendererStateBridge } from '@shared/assistant/rendererStateBridge'
import type { BridgeRequestMessage } from '@shared/assistant/stateBridgeProtocol'
import { workspace } from './__fixtures__/workspace'

describe('StateBridgeClient', () => {
  afterEach(() => vi.useRealTimers())

  it('matches responses to calls by id, in any order', async () => {
    const sent: BridgeRequestMessage[] = []
    const client = new StateBridgeClient(m => sent.push(m))

    const a = client.call('snapshot', {})
    const b = client.call('secrets', {})
    client.handleResponse({ id: sent[1].id, ok: true, result: ['b'] })
    client.handleResponse({ id: sent[0].id, ok: true, result: 'a' })

    await expect(a).resolves.toBe('a')
    await expect(b).resolves.toEqual(['b'])
    expect(client.pendingCount).toBe(0)
  })

  it('rejects with the renderer\'s error', async () => {
    const sent: BridgeRequestMessage[] = []
    const client = new StateBridgeClient(m => sent.push(m))
    const call = client.call('snapshot', {})
    client.handleResponse({ id: sent[0].id, ok: false, error: 'boom' })
    await expect(call).rejects.toThrow('boom')
  })

  it('times out, and ignores an answer that arrives late', async () => {
    vi.useFakeTimers()
    const sent: BridgeRequestMessage[] = []
    const client = new StateBridgeClient(m => sent.push(m), 50)

    const call = client.call('snapshot', {})
    vi.advanceTimersByTime(51)
    await expect(call).rejects.toThrow(/timed out/)

    expect(() => client.handleResponse({ id: sent[0].id, ok: true, result: 1 })).not.toThrow()
    expect(client.pendingCount).toBe(0)
  })

  it('fails the call when sending throws, e.g. no window is open', async () => {
    const client = new StateBridgeClient(() => { throw new Error('no window') })
    await expect(client.call('snapshot', {})).rejects.toThrow('no window')
    expect(client.pendingCount).toBe(0)
  })

  it('dispose fails every outstanding call', async () => {
    const client = new StateBridgeClient(() => {})
    const calls = [client.call('snapshot', {}), client.call('secrets', {})]
    client.dispose('window closed')
    for (const call of calls) await expect(call).rejects.toThrow('window closed')
  })
})

describe('bridge handler', () => {
  const renderer = new RendererStateBridge(workspace())
  const ask = async (op: BridgeRequestMessage['op'], args: any = {}) => {
    const response = await renderer.handle({ id: 1, op, args })
    if (!response.ok) throw new Error(response.error)
    return response.result as any
  }

  it('snapshot describes the tree and environments without any variable values', async () => {
    const snapshot = await ask('snapshot')

    expect(snapshot.collections[0]).toMatchObject({ id: 'col-1', name: 'Shop' })
    expect(snapshot.collections[0].requests[0]).toMatchObject({
      name: 'Health', method: 'GET', ref: { collectionId: 'col-1', folderPath: [], index: 0 },
    })
    expect(snapshot.collections[0].folders[0].requests.map((r: any) => r.ref)).toEqual([
      { collectionId: 'col-1', folderPath: ['Admin'], index: 0, uid: expect.any(String) },
      { collectionId: 'col-1', folderPath: ['Admin'], index: 1, uid: expect.any(String) },
    ])
    expect(snapshot.environments).toEqual([
      { id: 'env-dev', name: 'Dev', active: true, variableNames: ['baseUrl', 'tenant', 'apiToken'], secretNames: ['tenant'] },
      { id: 'env-prod', name: 'Prod', active: false, variableNames: ['password'], secretNames: [] },
    ])

    const text = JSON.stringify(snapshot)
    for (const value of ['acme-tenant', 'env-token-value', 'prod-password', 'dev.example.com']) {
      expect(text).not.toContain(value)
    }
  })

  it('follows a request by identity when positions shift, and loses it once deleted', async () => {
    // Its own workspace: this test rearranges the tree.
    const source = workspace()
    const own = new RendererStateBridge(source)
    const ask = async (op: BridgeRequestMessage['op'], args: any = {}) => {
      const response = await own.handle({ id: 1, op, args })
      if (!response.ok) throw new Error(response.error)
      return response.result as any
    }
    const snapshot = await ask('snapshot')
    const [orders, users] = snapshot.collections[0].folders[0].requests.map((r: any) => r.ref)
    const folder = source.collections()[0].Folders[0]

    // Orders is deleted: Users moves into its position.
    const removed = folder.Requests.splice(0, 1)[0]
    expect((await ask('getRequest', { ref: users })).request.Name).toBe('Users')
    // The old ref for Orders must not resolve to Users, which now sits there.
    expect(await ask('getRequest', { ref: orders })).toBeNull()

    // Moved to the collection root: still found.
    folder.Requests.splice(0, 1)
    source.collections()[0].Requests.push(removed)
    expect((await ask('getRequest', { ref: orders })).request.Name).toBe('Orders')
  })

  it('getRequest resolves a ref, and returns null once it no longer resolves', async () => {
    const detail = await ask('getRequest', { ref: { collectionId: 'col-1', folderPath: ['Admin'], index: 0 } })
    expect(detail.request.Name).toBe('Orders')
    expect(await ask('getRequest', { ref: { collectionId: 'col-1', folderPath: ['Gone'], index: 0 } })).toBeNull()
    expect(await ask('getRequest', { ref: { collectionId: 'nope', folderPath: [], index: 0 } })).toBeNull()
  })

  it('answers an unknown operation with an error rather than throwing', async () => {
    const response = await renderer.handle({ id: 9, op: 'dropTables' as any, args: {} })
    expect(response).toEqual({ id: 9, ok: false, error: expect.stringContaining('Unknown') })
  })

  it('returns plain copies that cannot mutate live state', async () => {
    const source = workspace()
    const detail = await new RendererStateBridge(source).handle({
      id: 1, op: 'getRequest', args: { ref: { collectionId: 'col-1', folderPath: [], index: 0 } },
    })
    ;(detail as any).result.request.Name = 'changed'
    expect(source.collections()[0].Requests[0].Name).toBe('Health')
  })
})

describe('collectAppSecrets', () => {
  const values = collectAppSecrets(workspace()).map(s => s.value)

  it.each([
    ['a variable marked secret', 'acme-tenant'],
    ['a sensitively named variable', 'env-token-value'],
    ['a variable in an inactive environment', 'prod-password'],
    ['a global marked secret', 'build-agent-7'],
    ['a collection variable', 'collection-secret'],
    ['collection-level basic auth', 'basic-password'],
    ['request-level bearer auth', 'bearer-literal'],
    ['a sensitively named header', 'header-key-value'],
    ['an OAuth client secret', 'oauth-client-secret'],
    ['a cached OAuth access token', 'oauth-access'],
    ['a cached OAuth refresh token', 'oauth-refresh'],
    ['a cookie jar value', 'cookie-session-value'],
  ])('includes %s', (_label, value) => {
    expect(values).toContain(value)
  })

  it('leaves out ordinary values', () => {
    expect(values).not.toContain('https://dev.example.com')
    expect(values).not.toContain('application/json')
    expect(values).not.toContain('admin')
  })
})

describe('client and handler together', () => {
  it('round-trips through an in-memory transport', async () => {
    const renderer = new RendererStateBridge(workspace())
    const client: StateBridgeClient = new StateBridgeClient(message => {
      renderer.handle(message).then(response => client.handleResponse(response))
    })

    const snapshot = await client.call('snapshot', {})
    expect(snapshot.collections).toHaveLength(1)
    expect((await client.call('secrets', {})).length).toBeGreaterThan(10)
  })
})
