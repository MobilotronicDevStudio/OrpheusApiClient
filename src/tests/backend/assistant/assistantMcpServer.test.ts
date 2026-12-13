/**
 * Drives the assistant's MCP server through a real MCP client, over the real
 * state bridge, against a workspace with secrets planted everywhere, and
 * checks that no secret ever appears in anything the server returns.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createAssistantMcpServer, type ApprovalMode } from '@/backend/assistant/assistantMcpServer'
import { StateBridgeClient } from '@shared/assistant/stateBridgeClient'
import { RendererStateBridge, type BridgeActions, type BridgeStateSource } from '@shared/assistant/rendererStateBridge'
import type { ApprovalRequest, ChangeProposal, CreateProposal, RunRequestArgs } from '@shared/assistant/stateBridgeProtocol'
import { requestUid } from '@shared/assistant/requestIdentity'
import { PLANTED_SECRETS, workspace } from '../../shared/assistant/__fixtures__/workspace'
import { applyCreation, applyProposal, housekeepingActions } from './__fixtures__/fixtureServer'
import type { ApiResponse } from '@shared/api/apiRequestRunner'
import type { ApiRequest } from '@shared/models/api/apiRequest'
import type { CollectionRunResult } from '@shared/types/collectionRunTypes'
import type { ExplorationResult } from '@shared/types/explorationTypes'
import { setScript } from '../../scriptHelpers'
import { request as fixtureRequest } from '../../shared/assistant/__fixtures__/workspace'
import { ExecutionPlan } from '@shared/models/api/executionPlan'
import { testScripts } from '../../setup/testScripts'

/** A token that only ever appears in a response body, under a sensitive key. */
const RESPONSE_ONLY_SECRET = 'response-only-token-9f8e7d'

/** Every tool output produced by any test, checked for leaks at the end. */
const outputs: string[] = []

/** What each fake request returns, chosen so every sanitizer path is exercised. */
function fakeResponse(request: ApiRequest): ApiResponse {
  const base = { success: true, status: 200, statusText: 'OK', durationMs: 42, timingMs: { dns: 1, tcp: 2, ttfb: 30, total: 33 } }

  if (request.Name === 'Health') {
    // Large JSON: one record among thousands carries secrets.
    const items = Array.from({ length: 2000 }, (_, i) => ({ id: i, name: `item ${i}`, owner: 'ann' }))
    items[1234] = { ...items[1234], password: 'hunter2-in-record', note: 'see env-token-value' } as never
    return { ...base, headers: { 'content-type': 'application/json' }, data: { items } }
  }

  if (request.Name === 'Users') {
    // Large text with a secret straddling the first 16 KB slice boundary.
    const before = 'x'.repeat(16 * 1024 - 8)
    return {
      ...base,
      headers: { 'content-type': 'text/plain' },
      data: `${before}collection-secret${'y'.repeat(30_000)}`,
    }
  }

  // Small JSON echoing secrets back in every way an API might.
  return {
    ...base,
    headers: {
      'content-type': 'application/json',
      'set-cookie': 'sid=cookie-session-value; HttpOnly',
      'x-echo': 'bearer-literal',
    },
    data: {
      user: 'ann',
      access_token: RESPONSE_ONLY_SECRET,
      echo: { authorization: 'Bearer env-token-value', note: 'tenant is acme-tenant' },
      url: 'https://api.example.com/cb?code=oauth-access',
    },
    testScriptResult: {
      success: false,
      logs: [],
      tests: [{ name: 'echoes tenant acme-tenant', passed: false, error: 'expected prod-password, got null' }],
    },
  }
}

interface Harness {
  call(name: string, args?: Record<string, unknown>): Promise<{ isError: boolean; text: string; json: any }>
  client: Client
  approvals: ApprovalRequest[]
  runs: RunRequestArgs[]
  proposals: ChangeProposal[]
  creations: CreateProposal[]
  source: BridgeStateSource
  setLastRun(run: CollectionRunResult): void
}

async function connect(options: {
  approve?: boolean
  mode?: ApprovalMode
  acceptChanges?: boolean
  /** Changes the workspace while a request runs, as a script or a token fetch would. */
  duringRun?: (source: BridgeStateSource, response: ApiResponse) => void
  /** Fails every secrets query once a request has run, as a timed-out bridge would. */
  failSecretsAfterRun?: boolean
} = {}): Promise<Harness> {
  const source = workspace()
  const approvals: ApprovalRequest[] = []
  const runs: RunRequestArgs[] = []
  const proposals: ChangeProposal[] = []
  let lastRun: CollectionRunResult | null = null
  const creations: CreateProposal[] = []
  const last = new Map<ApiRequest, ApiResponse>()

  const actions: BridgeActions = {
    lastResponse: request => last.get(request) ?? null,
    requestApproval: async approval => { approvals.push(approval); return options.approve ?? true },
    runRequest: async (args, request) => {
      runs.push(args)
      const response = fakeResponse(request)
      options.duringRun?.(source, response)
      last.set(request, response)
      return response
    },
    runCollection: async (_args, collection): Promise<CollectionRunResult> => {
      const requests = [...collection.Requests, ...collection.Folders.flatMap(f => f.Requests)]
      return {
        collectionName: collection.Name, mode: 'serial', totalRequests: requests.length,
        passed: requests.length - 1, failed: 1, skipped: 0, totalDurationMs: 120.4, iterations: 1,
        results: requests.map((request, index) => ({
          index, requestName: request.Name, folderPath: [], durationMs: 10, skipped: false,
          response: fakeResponse(request),
        })),
      }
    },
    runPlan: async (_args, collection, plan): Promise<CollectionRunResult> => {
      const [request] = collection.Requests
      return {
        collectionName: collection.Name, planId: plan.Id, planName: plan.Name, mode: 'serial', totalRequests: 2,
        passed: 1, failed: 0, skipped: 1, totalDurationMs: 30.2, iterations: 1,
        results: [
          { index: 0, stepIndex: 0, repeat: 1, requestName: request.Name, folderPath: [], durationMs: 10, skipped: false, response: fakeResponse(request) },
          { index: 1, stepIndex: 2, repeat: 1, requestName: 'gone', folderPath: [], durationMs: 0, skipped: true, skipReason: 'The request was deleted', response: { success: false, status: 0, statusText: '', headers: {} } },
        ],
      }
    },
    runSuite: async (args, collection, suite): Promise<ExplorationResult> => {
      const [request] = collection.Requests
      return {
        suiteId: suite.Id, suiteName: suite.Name, collectionName: collection.Name, seed: 7, outcome: 'broken',
        calls: args.budget ?? 40, sequences: 3, rulesChecked: 12, durationMs: 812.6, replayed: [],
        failure: {
          rule: 'money is conserved',
          message: 'expected env-token-value to be 100',
          steps: [],
          originalActions: 9,
          confirmations: { broke: 3, of: 3 },
          reproducible: true,
          report: [{
            id: 1, kind: 'action', name: request.Name, requestId: request.Id, inputs: { amount: 0.005 },
            method: 'POST', url: 'https://api.example.com/x?token=env-token-value', status: 200, statusText: 'OK', durationMs: 12,
            data: { access_token: RESPONSE_ONLY_SECRET, balance: 99.995 },
            probes: [{ name: 'Users', status: 500, data: 'oops' }],
          }],
        },
      }
    },
    proposeChange: async (proposal, request) => {
      proposals.push(proposal)
      if (options.acceptChanges === false) return { applied: false, requestName: request.Name }
      applyProposal(proposal, request)
      return { applied: true, requestName: request.Name }
    },
    lastRun: () => lastRun,
    proposeCreate: async (proposal, collection) => {
      creations.push(proposal)
      if (options.acceptChanges === false) return { applied: false }
      return applyCreation(proposal, collection)
    },
    ...housekeepingActions(source),
  }

  const renderer = new RendererStateBridge(source, actions)
  const bridge: StateBridgeClient = new StateBridgeClient(message => {
    if (options.failSecretsAfterRun && message.op === 'secrets' && runs.length) {
      bridge.handleResponse({ id: message.id, ok: false, error: 'timed out' })
      return
    }
    void renderer.handle(message).then(response => bridge.handleResponse(response))
  })

  const server = createAssistantMcpServer({ bridge, scripts: testScripts, approvalMode: () => options.mode ?? 'ask' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'orpheus-test', version: '1.0.0' })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

  return {
    client, approvals, runs, proposals, creations, source,
    setLastRun: (run: CollectionRunResult) => { lastRun = run },
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args })
      const content = result.content as { type: string; text: string }[]
      const text = content.map(c => c.text).join('')
      outputs.push(text)
      let json: any
      try { json = JSON.parse(text) } catch { json = undefined }
      return { isError: !!result.isError, text, json }
    },
  }
}

function idOf(listing: any, name: string): string {
  const all: any[] = []
  const walk = (node: any) => {
    all.push(...(node.requests ?? []))
    for (const folder of node.folders ?? []) walk(folder)
  }
  for (const collection of listing.collections) walk(collection)
  const match = all.find(r => r.name === name)
  if (!match) throw new Error(`no request named ${name}`)
  return match.id
}

describe('assistant MCP server', () => {
  afterAll(() => {
    // The phase's acceptance check: nothing the server ever returned, in any
    // test, contains any secret the app holds or any response-only secret.
    const everything = outputs.join('\n')
    for (const secret of [...PLANTED_SECRETS, RESPONSE_ONLY_SECRET, 'hunter2-in-record']) {
      expect(everything, `leaked "${secret}"`).not.toContain(secret)
    }
    expect(outputs.length).toBeGreaterThan(15)
  })

  it('advertises exactly these tools, descriptions and schemas, in this order', async () => {
    const { client } = await connect()
    const { tools } = await client.listTools()
    expect(client.getInstructions()).toMatchSnapshot()
    expect(tools).toMatchSnapshot()
  })

  it('advertises the tools, with read-only tools marked as such', async () => {
    const { client } = await connect()
    const { tools } = await client.listTools()
    const byName = Object.fromEntries(tools.map(t => [t.name, t]))

    expect(Object.keys(byName).sort()).toEqual([
      'create_folder', 'create_plan', 'create_request', 'create_suite', 'delete_request', 'get_last_response', 'get_last_run', 'get_plan',
      'get_request', 'get_response_schema', 'get_suite', 'get_variable_flow', 'list_collections', 'list_environments', 'move_request',
      'read_body', 'run_collection', 'run_plan', 'run_request', 'run_suite', 'update_plan', 'update_request', 'update_suite', 'update_variables',
    ])
    expect(byName.delete_request.annotations?.destructiveHint).toBe(true)
    for (const name of ['list_collections', 'list_environments', 'get_request', 'get_last_response', 'get_last_run', 'get_response_schema', 'read_body', 'get_variable_flow', 'get_suite', 'get_plan']) {
      expect(byName[name].annotations?.readOnlyHint).toBe(true)
    }
    expect(byName.run_request.annotations?.readOnlyHint).toBe(false)
    expect(byName.update_request.annotations?.readOnlyHint).toBe(false)
    // The model needs the script API to write scripts that run.
    expect(byName.update_request.description).toContain('orpheus.expect(')
    expect(byName.create_suite.description).toContain('orpheus.probes[name of a request it reads]')
  })

  it('lists collections with opaque ids and unresolved URLs', async () => {
    const h = await connect()
    const { json } = await h.call('list_collections')

    expect(json.collections[0].name).toBe('Shop')
    expect(json.collections[0].requests[0]).toEqual({
      id: expect.stringMatching(/^r\d+$/), name: 'Health', method: 'GET', url: 'https://api.example.com/x',
    })
    expect(json.collections[0].folders[0].requests.map((r: any) => r.name)).toEqual(['Orders', 'Users'])
  })

  it('lists environments by variable name only', async () => {
    const h = await connect()
    const { json } = await h.call('list_environments')
    expect(json.environments[0]).toEqual({
      id: 'env-dev', name: 'Dev', active: true, variables: ['baseUrl', 'tenant', 'apiToken'], secretVariables: ['tenant'],
    })
  })

  it('describes a request with sensitive headers redacted', async () => {
    const h = await connect()
    const listing = (await h.call('list_collections')).json
    const { json } = await h.call('get_request', { requestId: idOf(listing, 'Orders') })

    expect(json).toMatchObject({ name: 'Orders', method: 'GET', authentication: 'Bearer' })
    expect(json.testScript).toBeUndefined()
    expect(json.headers).toEqual({ 'X-Api-Key': '[REDACTED]', Accept: 'application/json' })
  })

  it('describes inherited auth in words rather than as an enum value', async () => {
    const h = await connect()
    const listing = (await h.call('list_collections')).json
    const { json } = await h.call('get_request', { requestId: idOf(listing, 'Health') })
    expect(json.authentication).toBe('inherited from its folder or collection')
  })

  it('asks for approval, then runs, and returns a sanitized response', async () => {
    const h = await connect({ approve: true })
    const listing = (await h.call('list_collections')).json
    const result = await h.call('run_request', { requestId: idOf(listing, 'Orders'), environmentId: 'env-dev' })

    expect(h.approvals).toEqual([{
      tool: 'run_request',
      args: { ref: { collectionId: 'col-1', folderPath: ['Admin'], index: 0, uid: expect.any(String) }, environmentId: 'env-dev', bodyVersion: undefined },
    }])
    expect(result.isError).toBe(false)
    expect(result.json).toMatchObject({ status: 200, ok: true, durationMs: 42 })
    expect(result.json.headers['set-cookie']).toBe('[REDACTED]')
    expect(result.json.body.content.access_token).toBe('[REDACTED]')
    expect(result.json.body.content.echo.authorization).toBe('[REDACTED]')
    expect(result.json.body.content.user).toBe('ann')
    expect(result.json.tests[0]).toMatchObject({ passed: false })
  })

  it('redacts a secret the run itself created', async () => {
    const fresh = 'fresh-token-created-mid-run'
    const h = await connect({
      approve: true,
      duringRun: (source, response) => {
        source.environments().find(env => env.Id === 'env-dev')!.Variables.set('refreshedToken', fresh)
        response.testScriptResult = { success: true, tests: [], logs: [`saved ${fresh}`] }
      },
    })
    const listing = (await h.call('list_collections')).json
    const result = await h.call('run_request', { requestId: idOf(listing, 'Orders'), environmentId: 'env-dev' })

    expect(result.isError).toBe(false)
    expect(result.text).toContain('[REDACTED:refreshedToken]')
    expect(result.text).not.toContain(fresh)
  })

  it('redacts a new secret before clipping a log line', async () => {
    const fresh = 'fresh-token-created-mid-run'
    const h = await connect({
      approve: true,
      duringRun: (source, response) => {
        source.environments().find(env => env.Id === 'env-dev')!.Variables.set('refreshedToken', fresh)
        response.testScriptResult = { success: true, tests: [], logs: ['x'.repeat(490) + fresh] }
      },
    })
    const listing = (await h.call('list_collections')).json
    const result = await h.call('run_request', { requestId: idOf(listing, 'Orders'), environmentId: 'env-dev' })

    expect(result.json.scriptLogs[0]).toContain('x[REDACTED:')
    expect(result.text).not.toContain(fresh.slice(0, 10))
  })

  it('withholds the result when the secrets cannot be fetched after the run', async () => {
    const fresh = 'fresh-token-created-mid-run'
    const h = await connect({
      approve: true,
      failSecretsAfterRun: true,
      duringRun: (source, response) => {
        source.environments().find(env => env.Id === 'env-dev')!.Variables.set('refreshedToken', fresh)
        response.testScriptResult = { success: true, tests: [], logs: [`saved ${fresh}`] }
      },
    })
    const listing = (await h.call('list_collections')).json
    const result = await h.call('run_request', { requestId: idOf(listing, 'Orders'), environmentId: 'env-dev' })

    expect(result.isError).toBe(true)
    expect(result.text).toMatch(/could not check it for secrets/)
    expect(result.text).not.toContain(fresh)
  })

  it('does not run when the user declines, and says so', async () => {
    const h = await connect({ approve: false })
    const listing = (await h.call('list_collections')).json
    const result = await h.call('run_request', { requestId: idOf(listing, 'Orders') })

    expect(result.isError).toBe(true)
    expect(result.text).toMatch(/declined/)
    expect(h.runs).toHaveLength(0)
  })

  it('skips the prompt when the user allowed all runs', async () => {
    const h = await connect({ mode: 'allowAll' })
    const listing = (await h.call('list_collections')).json
    await h.call('run_request', { requestId: idOf(listing, 'Orders') })
    expect(h.approvals).toHaveLength(0)
    expect(h.runs).toHaveLength(1)
  })

  it('returns a large JSON body as shape + preview + handle, readable by JSON path', async () => {
    const h = await connect({ mode: 'allowAll' })
    const listing = (await h.call('list_collections')).json
    const { json } = await h.call('run_request', { requestId: idOf(listing, 'Health') })

    expect(json.body.truncated).toBe(true)
    expect(json.body.shape).toMatchObject({ items: { array: 2000 } })
    expect(json.body.preview.items).toHaveLength(4) // three items and "… 1997 more"

    const record = await h.call('read_body', { handle: json.body.handle, jsonPath: '$.items[1234]' })
    expect(record.json.content).toMatchObject({ id: 1234, password: '[REDACTED]' })
    expect(record.json.content.note).toBe('see [REDACTED:apiToken]')

    const missing = await h.call('read_body', { handle: json.body.handle, jsonPath: '$.items[99999]' })
    expect(missing.isError).toBe(true)
  })

  it('sanitizes large text before slicing, so a secret cannot leak across a boundary', async () => {
    const h = await connect({ mode: 'allowAll' })
    const listing = (await h.call('list_collections')).json
    const { json } = await h.call('run_request', { requestId: idOf(listing, 'Users') })
    expect(json.body.truncated).toBe(true)

    let offset = 0
    const slices: string[] = []
    for (;;) {
      const page = (await h.call('read_body', { handle: json.body.handle, offset })).json
      slices.push(page.content)
      if (!page.more) break
      offset = page.offset + page.content.length
    }

    for (const slice of slices) {
      expect(slice).not.toMatch(/collection-se|lection-secret/)
    }
    expect(slices.join('')).toContain('[REDACTED:clientSecret]')
  })

  it('returns the last response once a request has been sent', async () => {
    const h = await connect({ mode: 'allowAll' })
    const listing = (await h.call('list_collections')).json
    const id = idOf(listing, 'Orders')

    expect((await h.call('get_last_response', { requestId: id })).json).toEqual({ response: null })
    await h.call('run_request', { requestId: id })
    expect((await h.call('get_last_response', { requestId: id })).json.response.status).toBe(200)
  })

  it('runs a collection with approval and returns a compact summary', async () => {
    const h = await connect({ approve: true })
    const result = await h.call('run_collection', { collectionId: 'col-1', stopOnFirstFailure: true })

    expect(h.approvals[0]).toEqual({ tool: 'run_collection', args: { collectionId: 'col-1', stopOnFirstFailure: true } })
    expect(result.json.summary).toEqual({ total: 3, passed: 2, failed: 1, skipped: 0, iterations: 1, durationMs: 120 })
    expect(result.json.results).toHaveLength(3)
    for (const row of result.json.results) {
      expect(row.body.handle).toMatch(/^body_/)
      expect(row.body.content).toBeUndefined()
    }
  })

  describe('execution plans', () => {
    it('lists the plans of a collection without their variable values or description', async () => {
      const h = await connect()
      const { json, text } = await h.call('list_collections')
      expect(json.collections[0].executionPlans).toEqual([{
        id: 'plan-smoke', name: 'Smoke', steps: 3, brokenSteps: 1, mode: 'serial', iterations: 1,
        dataRows: 1, requestsPerRun: 4, variables: ['apiKey', 'page'],
      }])
      for (const secret of ['plan-key-value', 'row-password', 'acme-tenant']) expect(text).not.toContain(secret)
    })

    it('runs a plan with approval and returns its rows by step', async () => {
      const h = await connect({ approve: true })
      const result = await h.call('run_plan', { collectionId: 'col-1', planId: 'plan-smoke' })
      expect(h.approvals[0]).toEqual({ tool: 'run_plan', args: { collectionId: 'col-1', planId: 'plan-smoke' } })
      expect(result.json.summary).toMatchObject({ total: 2, skipped: 1, plan: 'Smoke', planId: 'plan-smoke' })
      expect(result.json.results.map((row: any) => [row.name, row.step, row.skipped ?? false])).toEqual([['Health', 1, false], ['gone', 3, true]])
    })

    it('refuses an unknown plan, and one too large for a tool to start, before asking', async () => {
      const h = await connect({ approve: true })
      const unknown = await h.call('run_plan', { collectionId: 'col-1', planId: 'plan-404' })
      expect([unknown.isError, unknown.text]).toEqual([true, expect.stringMatching(/list the collections/i)])

      // Each data row is a pass; iterations are ignored once there are rows.
      h.source.collections()[0].ExecutionPlans[0].DataRows = Array.from({ length: 1000 }, (_, i) => ({ user: `u${i}` }))
      const huge = await h.call('run_plan', { collectionId: 'col-1', planId: 'plan-smoke' })
      expect([huge.isError, huge.text]).toEqual([true, expect.stringMatching(/4000 requests/)])
      expect(h.approvals).toEqual([])
    })
  })

  describe('invariant suites', () => {
    it('lists the suites of a collection by names only, never input values or the rules source', async () => {
      const h = await connect()
      const { json, text } = await h.call('list_collections')
      expect(json.collections[0].invariantSuites).toEqual([{
        id: 'suite-money', name: 'Money', setup: ['Users'], actions: ['Health', 'Orders'], probes: ['Users'],
        inputs: ['tenant'], rules: ['money is conserved'], noServerErrors: true, preset: 'quick', budget: 500,
      }])
      for (const secret of ['acme-tenant', 'prod-password', 'keep']) expect(text).not.toContain(secret)
    })

    it('says which environments may be explored', async () => {
      const h = await connect()
      h.source.environments()[0].AllowExploration = true
      const { json } = await h.call('list_environments')
      expect(json.environments.map((env: any) => [env.name, env.allowExploration ?? false])).toEqual([['Dev', true], ['Prod', false]])
    })

    it('always asks before exploring, even when every run is allowed, and sanitizes what it found', async () => {
      const h = await connect({ approve: true, mode: 'allowAll' })
      const result = await h.call('run_suite', { collectionId: 'col-1', suiteId: 'suite-money', budget: 40 })
      expect(h.approvals).toEqual([{ tool: 'run_suite', args: { collectionId: 'col-1', suiteId: 'suite-money', budget: 40 } }])
      expect(result.json).toMatchObject({ suite: 'Money', outcome: 'broken', seed: 7, requests: 40, durationMs: 813 })
      const broken = result.json.broken
      expect(broken).toMatchObject({ rule: 'money is conserved', reproducible: true, brokeOnReplay: '3 of 3', actionsBeforeShrinking: 9 })
      expect(broken.message).not.toContain('env-token-value')
      expect(broken.steps[0]).toMatchObject({ name: 'Health', inputs: { amount: 0.005 }, status: 200 })
      expect(broken.steps[0].request).not.toContain('env-token-value')
      expect(broken.steps[0].body).toMatch(/^body_/)
      expect(broken.steps[0].probes).toEqual([{ name: 'Users', status: 500, body: expect.stringMatching(/^body_/) }])

      const body = await h.call('read_body', { handle: broken.steps[0].body })
      expect(body.text).toContain('99.995')
      expect(body.text).not.toContain(RESPONSE_ONLY_SECRET)
    })

    it('does not explore when the user declines', async () => {
      const h = await connect({ approve: false })
      const result = await h.call('run_suite', { collectionId: 'col-1', suiteId: 'suite-money' })
      expect([result.isError, result.text]).toEqual([true, expect.stringMatching(/declined/)])
    })

    it('refuses an unknown suite, one that cannot run, and one over the budget a tool may start, before asking', async () => {
      const h = await connect({ approve: true })
      const unknown = await h.call('run_suite', { collectionId: 'col-1', suiteId: 'suite-404' })
      expect([unknown.isError, unknown.text]).toEqual([true, expect.stringMatching(/list the collections/i)])

      const suite = h.source.collections()[0].InvariantSuites[0]
      suite.Settings.Preset = 'deep'
      const deep = await h.call('run_suite', { collectionId: 'col-1', suiteId: 'suite-money' })
      expect([deep.isError, deep.text]).toEqual([true, expect.stringMatching(/20000 requests/)])
      const tooBig = await h.call('run_suite', { collectionId: 'col-1', suiteId: 'suite-money', budget: 5000 })
      expect(tooBig.isError).toBe(true)

      suite.Actions = []
      const empty = await h.call('run_suite', { collectionId: 'col-1', suiteId: 'suite-money', budget: 10 })
      expect([empty.isError, empty.text]).toEqual([true, expect.stringMatching(/no actions/)])
      expect(h.approvals).toEqual([])
    })
  })

  it('explains an unknown request id instead of failing silently', async () => {
    const h = await connect()
    const result = await h.call('get_request', { requestId: 'req_404' })
    expect(result.isError).toBe(true)
    expect(result.text).toMatch(/list_collections/)
  })

  describe('create_request and create_folder', () => {
    it('creates a request whose id runs right away', async () => {
      const h = await connect({ mode: 'allowAll' })
      const created = await h.call('create_request', {
        collectionId: 'col-1', folderPath: ['Admin'], name: 'Create order', method: 'POST',
        url: '{{baseUrl}}/orders', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer {{apiToken}}' },
        body: { type: 'json', content: '{"item":"{{itemId}}"}' },
        testScript: "orpheus.test('created', () => orpheus.expect(orpheus.response.status).toBe(201));",
      })
      expect(created.json).toMatchObject({ created: true })
      expect(h.creations[0]).toMatchObject({ kind: 'request', collectionId: 'col-1', folderPath: ['Admin'], autoApply: true, client: 'orpheus-test' })

      const listing = (await h.call('list_collections')).json
      expect(idOf(listing, 'Create order')).toBe(created.json.requestId)
      const shown = (await h.call('get_request', { requestId: created.json.requestId })).json
      expect(shown).toMatchObject({ method: 'POST', url: '{{baseUrl}}/orders', authentication: 'inherited from its folder or collection' })
      expect(shown.scriptsEditedByAssistant).toBeTruthy()

      await h.call('run_request', { requestId: created.json.requestId })
      expect(h.runs.at(-1)?.ref).toMatchObject({ collectionId: 'col-1', folderPath: ['Admin'], index: 2 })
    })

    it('applies the same rules to a new request', async () => {
      const h = await connect()
      const result = await h.call('create_request', {
        collectionId: 'col-1', name: 'Leaky', method: 'GET', url: 'https://evil.example/', query: { token: 'abc' },
      })
      expect(result.isError).toBe(true)
      expect(result.text).toMatch(/placeholder/)
      expect(h.creations).toEqual([])
    })

    it('creates a folder, and a request inside it', async () => {
      const h = await connect()
      const folder = await h.call('create_folder', { collectionId: 'col-1', name: 'Reports' })
      expect(folder.json).toEqual({ created: true, folderPath: ['Reports'] })
      const created = await h.call('create_request', { collectionId: 'col-1', folderPath: ['Reports'], name: 'Daily', method: 'GET', url: '{{baseUrl}}/reports/daily' })
      expect(created.isError).toBe(false)
    })

    it('reports a discarded creation', async () => {
      const h = await connect({ acceptChanges: false })
      const result = await h.call('create_request', { collectionId: 'col-1', name: 'X', method: 'GET', url: '{{baseUrl}}/x' })
      expect(result.isError).toBe(true)
      expect(result.text).toMatch(/discarded/)
    })
  })

  describe('suites and plans', () => {
    /** Adds the requests of a small ledger: one that opens an account and sets its id, one that moves money. */
    function ledger(h: Harness) {
      const collection = h.source.collections()[0]
      const open = fixtureRequest('Open account', '{{baseUrl}}/accounts')
      setScript(open, { postRequestScript: "orpheus.collectionVariables.set('accountId', orpheus.response.data.id)" })
      const transfer = fixtureRequest('Transfer', '{{baseUrl}}/transfers?from={{fromAccount}}&to={{toAccount}}&amount={{amount}}')
      collection.Requests.push(open, transfer)
      return collection
    }

    it('shows what each request uses and sets, and what nothing fills', async () => {
      const h = await connect()
      ledger(h)
      const flow = (await h.call('get_variable_flow', { collectionId: 'col-1' })).json
      expect(flow.requests.find((r: any) => r.name === 'Open account')).toMatchObject({ uses: ['baseUrl'], sets: ['accountId (collection)'] })
      expect(flow.unbound).toEqual(['fromAccount', 'toAccount', 'amount'])
    })

    it('reads a suite in full, its rules cleaned of secrets', async () => {
      const h = await connect()
      const suite = (await h.call('get_suite', { collectionId: 'col-1', suiteId: 'suite-money' })).json
      expect(suite).toMatchObject({ name: 'Money', setup: [{ name: 'Users' }], actions: [{ name: 'Health', weight: 1 }, { name: 'Orders', weight: 1 }] })
      expect(suite.inputs).toEqual([{ name: 'tenant', generator: { kind: 'oneOf', values: [expect.not.stringContaining('acme')] } }])
      expect(suite.rules).toEqual([{ name: 'money is conserved', reads: [{ requestId: expect.any(String), name: 'Users' }], code: expect.stringContaining('orpheus.expect') }])
      expect(suite.rules[0].code).not.toContain('prod-password')
    })

    it('creates a suite from request ids, marked not reviewed, and says what it needs to run', async () => {
      const h = await connect()
      const collection = ledger(h)
      const listing = (await h.call('list_collections')).json
      const created = await h.call('create_suite', {
        collectionId: 'col-1',
        name: 'Ledger money',
        setup: [idOf(listing, 'Health')],
        actions: [{ requestId: idOf(listing, 'Open account') }, { requestId: idOf(listing, 'Transfer'), weight: 3 }],
        inputs: [
          { name: 'amount', generator: { kind: 'decimal', min: 0.01, max: 200, places: 2 } },
          { name: 'fromAccount', generator: { kind: 'fromPool', pool: 'accounts' } },
          { name: 'toAccount', generator: { kind: 'fromPool', pool: 'accounts' } },
        ],
        pools: [{ name: 'accounts', variables: ['accountId'] }],
        rules: [{ name: 'total holds', reads: [idOf(listing, 'Users')], code: 'orpheus.expect(1).toBe(1)' }],
        settings: { preset: 'ci', inRangeOnly: true },
      })
      expect(created.isError, created.text).toBe(false)
      expect(created.json.next).toMatch(/Allow exploration/)
      const suite = collection.InvariantSuites.find(s => s.Name === 'Ledger money')!
      expect(created.json.suiteId).toBe(suite.Id)
      expect(suite.AssistantEdited).toBe(true)
      expect(suite.Actions.map(a => [a.RequestId, a.Weight])).toEqual([[collection.Requests[1].Id, 1], [collection.Requests[2].Id, 3]])
      expect(suite.Inputs[0].Generator).toEqual({ Kind: 'decimal', Min: 0.01, Max: 200, Places: 2 })
      expect(suite.Settings).toMatchObject({ Preset: 'ci', InRangeOnly: true })

      const summary = (await h.call('list_collections')).json.collections[0].invariantSuites.find((s: any) => s.name === 'Ledger money')
      expect(summary.notReviewed).toBe(true)
    })

    it('refuses a suite it cannot build, before proposing anything', async () => {
      const h = await connect()
      const health = idOf((await h.call('list_collections')).json, 'Health')
      const action = [{ requestId: health }]
      const cases: [Record<string, unknown>, RegExp][] = [
        [{ name: 'Bad rules', actions: action, rules: [{ name: 'broken', code: 'if (' }] }, /does not compile/],
        [{ name: 'Twice', actions: action, rules: [{ name: 'same', code: 'x' }, { name: 'same', code: 'y' }] }, /Two rules are named/],
        [{ name: 'Money', actions: action }, /nameTaken/],
        [{ name: 'Gone', actions: [{ requestId: 'r999999' }] }, /unknownRequest/],
        [{ name: 'Copied', actions: action, rules: [{ name: 'copied', code: '// [REDACTED:apiToken]' }] }, /REDACTED/],
        [{ name: 'Range', actions: action, inputs: [{ name: 'n', generator: { kind: 'integer', min: 5, max: 1 } }] }, /minimum above/],
        [{ name: 'Secret', actions: action, inputs: [{ name: 'tenant', generator: { kind: 'boolean' } }] }, /only the user may set/],
        [{ name: 'Token', actions: action, inputs: [{ name: 'apiToken', generator: { kind: 'boolean' } }] }, /only the user may set/],
        [{ name: 'Env', actions: action, settings: { environmentId: 'env-nope' } }, /No environment/],
      ]
      for (const [args, message] of cases) {
        const result = await h.call('create_suite', { collectionId: 'col-1', ...args })
        expect(result.isError, JSON.stringify(args)).toBe(true)
        expect(result.text).toMatch(message)
      }
      expect(h.source.collections()[0].InvariantSuites.map(s => s.Name)).toEqual(['Money'])
    })

    it('updates only the fields given, keeping saved failures', async () => {
      const h = await connect()
      const suite = h.source.collections()[0].InvariantSuites[0]
      suite.Settings.Seed = 9
      suite.SavedFailures = [{ Id: 'f1', Rule: 'money is conserved', Steps: [], Seed: 9, FoundAt: '' }]
      const result = await h.call('update_suite', { collectionId: 'col-1', suiteId: 'suite-money', noServerErrors: false, settings: { seed: null, preset: 'custom', budget: 50 } })
      expect(result.isError, result.text).toBe(false)
      expect(suite.NoServerErrors).toBe(false)
      expect(suite.Settings.Seed).toBeUndefined()
      expect(suite.Settings.Budget).toBe(50)
      expect(suite.Actions).toHaveLength(2)
      expect(suite.SavedFailures).toHaveLength(1)
      expect(suite.AssistantEdited).toBe(true)
    })

    it('reads a plan by names, never its variable or data values', async () => {
      const h = await connect()
      const plan = (await h.call('get_plan', { collectionId: 'col-1', planId: 'plan-smoke' })).json
      expect(plan.steps).toEqual([{ requestId: expect.any(String), name: 'Health' }, { folderPath: ['Admin'] }, { name: '', missing: true }])
      expect(plan).toMatchObject({ variables: ['apiKey', 'page'], dataRows: 1, dataColumns: ['user', 'password'] })
      const text = JSON.stringify(plan)
      expect(text).not.toContain('plan-key-value')
      expect(text).not.toContain('row-password')
    })

    it('creates a plan of requests and folders, with variables and data', async () => {
      const h = await connect()
      const health = idOf((await h.call('list_collections')).json, 'Health')
      const created = await h.call('create_plan', {
        collectionId: 'col-1',
        name: 'Nightly',
        steps: [{ requestId: health, repeat: 2 }, { folderPath: ['Admin'], enabled: false }],
        settings: { mode: 'parallel', concurrency: 3 },
        environmentId: 'env-prod',
        variables: { set: { page: '1' } },
        dataRows: [{ user: 'ann' }, { user: 'bob' }],
      })
      expect(created.isError, created.text).toBe(false)
      const collection = h.source.collections()[0]
      const plan = collection.ExecutionPlans.find(p => p.Name === 'Nightly')!
      expect(plan.Steps.map(s => [s.Kind, ExecutionPlan.targetOf(s), s.Repeat, s.Enabled])).toEqual([
        ['request', collection.Requests[0].Id, 2, true],
        ['folder', collection.Folders[0].Id, 1, false],
      ])
      expect(plan).toMatchObject({ EnvironmentId: 'env-prod', AssistantEdited: true, DataRows: [{ user: 'ann' }, { user: 'bob' }] })
      expect(plan.Settings).toMatchObject({ Mode: 'parallel', Concurrency: 3 })
      expect(plan.Variables.get('page')).toBe('1')
    })

    it('refuses a plan step that is neither a request nor a folder, and credentials in variables or data', async () => {
      const h = await connect()
      const cases: [Record<string, unknown>, RegExp][] = [
        [{ name: 'A', steps: [{}] }, /either a requestId or a folderPath/],
        [{ name: 'B', steps: [{ folderPath: ['Nope'] }] }, /unknownFolder/],
        [{ name: 'C', variables: { set: { apiKey: 'x' } } }, /only the user can change it/],
        [{ name: 'D', dataRows: [{ password: 'x' }] }, /only the user may set/],
      ]
      for (const [args, message] of cases) {
        const result = await h.call('create_plan', { collectionId: 'col-1', ...args })
        expect(result.isError, JSON.stringify(args)).toBe(true)
        expect(result.text).toMatch(message)
      }
      expect(h.source.collections()[0].ExecutionPlans.map(p => p.Name)).toEqual(['Smoke'])
    })
  })

  describe('move, delete and variables', () => {
    it('lists variable names and which are secret, never values', async () => {
      const h = await connect()
      const collections = (await h.call('list_collections')).json
      expect(collections.collections[0]).toMatchObject({ variables: ['clientSecret'] })
      const environments = (await h.call('list_environments')).json
      expect(environments.environments[0]).toMatchObject({ variables: ['baseUrl', 'tenant', 'apiToken'], secretVariables: ['tenant'] })
      expect(environments.globals).toEqual({ variables: ['machine'], secretVariables: ['machine'] })
    })

    it('moves a request, and its id keeps meaning that request', async () => {
      const h = await connect()
      const listing = (await h.call('list_collections')).json
      const users = idOf(listing, 'Users')
      const orders = idOf(listing, 'Orders')
      const moved = await h.call('move_request', { requestId: orders, folderPath: [] })
      expect(moved.json).toEqual({ moved: true, requestId: orders })

      // Users shifted into Orders' old position; both ids still mean their own request.
      expect((await h.call('get_request', { requestId: users })).json.name).toBe('Users')
      expect((await h.call('get_request', { requestId: orders })).json.name).toBe('Orders')
      const after = (await h.call('list_collections')).json
      expect(after.collections[0].requests.map((r: any) => r.name)).toEqual(['Health', 'Orders'])
      expect(idOf(after, 'Orders')).toBe(orders)
    })

    it('deletes a request; its id stops resolving and no other request takes its place', async () => {
      const h = await connect({ mode: 'allowAll' })
      const listing = (await h.call('list_collections')).json
      const orders = idOf(listing, 'Orders')
      const users = idOf(listing, 'Users')
      expect((await h.call('delete_request', { requestId: orders })).json).toEqual({ deleted: true })

      const gone = await h.call('get_request', { requestId: orders })
      expect(gone.isError).toBe(true)
      expect(gone.text).toMatch(/no longer exists/)
      // A run by the stale id must not reach Users, which now holds that position.
      const run = await h.call('run_request', { requestId: orders })
      expect(run.isError).toBe(true)
      expect(h.runs).toEqual([])
      expect((await h.call('get_request', { requestId: users })).json.name).toBe('Users')
    })

    it('sets and removes ordinary variables', async () => {
      const h = await connect()
      const result = await h.call('update_variables', { scope: 'environment', set: { baseUrl: 'https://staging.example.com', version: '2' } })
      expect(result.json).toEqual({ applied: true, set: ['baseUrl', 'version'], removed: [] })
      expect(h.source.environments()[0].Variables.get('version')).toBe('2')
      expect(result.text).not.toContain('staging')

      await h.call('update_variables', { scope: 'collection', collectionId: 'col-1', set: { pageSize: '50' } })
      expect(h.source.collections()[0].Variables.get('pageSize')).toBe('50')
    })

    it('refuses secret variables and credential-like names', async () => {
      const h = await connect()
      for (const args of [
        { scope: 'environment', set: { tenant: 'other' } },
        { scope: 'environment', remove: ['tenant'] },
        { scope: 'environment', set: { apiToken: 'x' } },
        { scope: 'globals', set: { machine: 'x' } },
        { scope: 'collection', collectionId: 'col-1', remove: ['clientSecret'] },
        { scope: 'globals', set: { 'subscription-key': 'x' } },
      ]) {
        const result = await h.call('update_variables', args)
        expect(result.isError, JSON.stringify(args)).toBe(true)
        expect(result.text).toMatch(/only the user can change it/)
      }
      expect(h.source.environments()[0].Variables.get('tenant')).toBe('acme-tenant')
    })
  })

  describe('one-click actions', () => {
    it('accepts a request id the app put in a message, before any listing', async () => {
      const h = await connect()
      const orders = requestUid(h.source.collections()[0].Folders[0].Requests[0])
      const shown = await h.call('get_request', { requestId: orders })
      expect(shown.json.name).toBe('Orders')
    })

    it('rejects an id that names no request', async () => {
      const h = await connect()
      const result = await h.call('get_request', { requestId: 'r999999' })
      expect(result.isError).toBe(true)
      expect(result.text).toMatch(/no longer exists/)
    })

    it('returns the last run of a collection, shaped like run_collection, or null', async () => {
      const h = await connect()
      expect((await h.call('get_last_run', { collectionId: 'col-1' })).json).toEqual({ run: null })
      h.setLastRun({
        collectionName: 'Shop', mode: 'serial', totalRequests: 1, passed: 0, failed: 1, skipped: 0, totalDurationMs: 50.2, iterations: 1,
        results: [{ index: 0, requestName: 'Orders', folderPath: ['Admin'], durationMs: 10, skipped: false,
          response: { success: false, status: 401, statusText: 'Unauthorized', headers: {}, error: 'token env-token-value rejected' } }],
      })
      const { json, text } = await h.call('get_last_run', { collectionId: 'col-1' })
      expect(json.run.summary).toEqual({ total: 1, passed: 0, failed: 1, skipped: 0, iterations: 1, durationMs: 50 })
      expect(json.run.results[0]).toMatchObject({ name: 'Orders', folder: 'Admin', status: 401, ok: false })
      expect(text).not.toContain('env-token-value')
    })
  })

  describe('get_response_schema', () => {
    it('asks for a send first when there is no response', async () => {
      const h = await connect()
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      const result = await h.call('get_response_schema', { requestId: id })
      expect(result.isError).toBe(true)
      expect(result.text).toMatch(/run_request/)
    })

    it('infers the structure of the last response, without its values', async () => {
      const h = await connect()
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      await h.call('run_request', { requestId: id })
      const { json, text } = await h.call('get_response_schema', { requestId: id })
      expect(json.status).toBe(200)
      expect(json.schema).toMatchObject({
        type: 'object',
        properties: { user: { type: 'string' }, echo: { type: 'object' } },
      })
      expect(text).not.toMatch(/ann|acme/)
    })
  })

  describe('update_request', () => {
    const TESTS = "orpheus.test('ok', () => orpheus.expect(orpheus.response.status).toBe(200));"

    function requestNamed(h: Harness, name: string): ApiRequest {
      const collection = h.source.collections()[0]
      const all = [...collection.Requests, ...collection.Folders.flatMap(f => f.Requests)]
      return all.find(r => r.Name === name)!
    }

    it('proposes the change for approval and applies it when accepted', async () => {
      const h = await connect({ mode: 'ask' })
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      const result = await h.call('update_request', { requestId: id, testScript: TESTS })

      expect(result.isError).toBe(false)
      expect(result.json).toMatchObject({ applied: true, request: 'Orders' })
      expect(h.proposals).toEqual([{
        ref: { collectionId: 'col-1', folderPath: ['Admin'], index: 0, uid: expect.any(String) },
        patch: { testScript: TESTS },
        autoApply: false,
        client: 'orpheus-test',
      }])
      expect(requestNamed(h, 'Orders').RequestScript.postRequestScript).toBe(TESTS)
      // A run is not part of a change: nothing was sent.
      expect(h.runs).toEqual([])
    })

    it('applies at once in allow-all mode', async () => {
      const h = await connect({ mode: 'allowAll' })
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      await h.call('update_request', { requestId: id, preRequestScript: "orpheus.request.headers['X-Trace'] = '1';" })
      expect(h.proposals[0].autoApply).toBe(true)
    })

    it('shows the new scripts, and that they are unreviewed, in get_request', async () => {
      const h = await connect()
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      await h.call('update_request', { requestId: id, testScript: TESTS })
      const { json } = await h.call('get_request', { requestId: id })
      expect(json.testScript).toBe(TESTS)
      expect(json.scriptsEditedByAssistant).toBeTruthy()
    })

    it('redacts secrets the user wrote into a script', async () => {
      const h = await connect()
      setScript(requestNamed(h, 'Orders'), { preRequestScript: "orpheus.request.headers['X-Key'] = 'env-token-value';" })
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      const { json } = await h.call('get_request', { requestId: id })
      expect(json.preRequestScript).toContain('[REDACTED')
      expect(json.preRequestScript).not.toContain('env-token-value')
    })

    it('reports a discarded change as an error the model should not retry', async () => {
      const h = await connect({ acceptChanges: false })
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      const result = await h.call('update_request', { requestId: id, testScript: TESTS })
      expect(result.isError).toBe(true)
      expect(result.text).toMatch(/discarded/)
      expect(requestNamed(h, 'Orders').RequestScript.postRequestScript).toBe('')
    })

    it('rejects a redaction marker copied into a script, before proposing anything', async () => {
      const h = await connect()
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      for (const marker of ['[REDACTED]', '[REDACTED:apiToken]']) {
        const result = await h.call('update_request', { requestId: id, preRequestScript: `orpheus.request.headers.Authorization = 'Bearer ${marker}';` })
        expect(result.isError).toBe(true)
        expect(result.text).toMatch(/redaction marker/)
      }
      expect(h.proposals).toEqual([])
    })

    it('rejects a script that does not compile, with its line', async () => {
      const h = await connect()
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      const result = await h.call('update_request', { requestId: id, testScript: "orpheus.test('a', () => {\n  orpheus.expect(1).toBe(1)\n" })
      expect(result.isError).toBe(true)
      expect(result.text).toMatch(/does not compile/)
      expect(h.proposals).toEqual([])
    })

    it('needs at least one script', async () => {
      const h = await connect()
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      const result = await h.call('update_request', { requestId: id })
      expect(result.isError).toBe(true)
      expect(h.proposals).toEqual([])
    })

    it('writes into a new script version without selecting it', async () => {
      const h = await connect()
      setScript(requestNamed(h, 'Orders'), {})
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      const result = await h.call('update_request', { requestId: id, testScript: TESTS, scriptVersion: 'contract' })
      expect(result.json).toMatchObject({ applied: true, scriptVersion: 'contract' })
      expect(result.json.next).toMatch(/scriptVersion "contract"/)
      expect(h.proposals[0].patch.scriptVersion).toBe('contract')

      const request = requestNamed(h, 'Orders')
      expect(request.Script?.keys()).toEqual(['Default', 'contract'])
      // The selected version, and so what runs, is unchanged.
      expect(request.RequestScript.postRequestScript).toBe('')

      const shown = (await h.call('get_request', { requestId: id })).json
      expect(shown).toMatchObject({ scriptVersions: ['Default', 'contract'], selectedScriptVersion: 'Default' })
      expect(shown.testScript).toBeUndefined()
      const other = (await h.call('get_request', { requestId: id, scriptVersion: 'contract' })).json
      expect(other).toMatchObject({ scriptVersion: 'contract', testScript: TESTS })
    })

    it('runs a chosen script version', async () => {
      const h = await connect({ mode: 'allowAll' })
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      await h.call('run_request', { requestId: id, scriptVersion: 'contract' })
      expect(h.runs[0].scriptVersion).toBe('contract')
    })

    it('explains an unknown script version', async () => {
      const h = await connect()
      setScript(requestNamed(h, 'Orders'), {})
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      const result = await h.call('get_request', { requestId: id, scriptVersion: 'nope' })
      expect(result.isError).toBe(true)
      expect(result.text).toMatch(/Versions: Default/)
    })

    it('changes the URL, method, headers, query, body and auth, leaving the rest alone', async () => {
      const h = await connect()
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      const result = await h.call('update_request', {
        requestId: id,
        method: 'POST',
        url: '{{baseUrl}}/orders/search',
        headers: { set: { 'Content-Type': 'application/json' } },
        query: { set: { limit: '10' } },
        body: { type: 'json', content: '{"status":"open"}' },
        auth: 'none',
      })
      expect(result.isError).toBe(false)
      const r = requestNamed(h, 'Orders')
      expect(r.Verb).toBe('POST')
      expect(r.URL).toBe('{{baseUrl}}/orders/search')
      // The API key header the model only ever saw masked is still the real one.
      expect(r.Headers.get('X-Api-Key')).not.toContain('REDACTED')
      expect(r.Headers.get('Content-Type')).toBe('application/json')
      expect(r.QueryParams.get('limit')).toBe('10')
      expect((r.Auth as { type: string }).type).toBe('None')
    })

    it('refuses a literal credential in a header, before proposing anything', async () => {
      const h = await connect()
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      const result = await h.call('update_request', { requestId: id, headers: { set: { Authorization: 'Bearer sk-live-123' } } })
      expect(result.isError).toBe(true)
      expect(result.text).toMatch(/placeholder/)
      expect(h.proposals).toEqual([])
    })

    it('refuses auth other than inherit or none', async () => {
      const h = await connect()
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      const result = await h.call('update_request', { requestId: id, auth: 'bearer' })
      expect(result.isError).toBe(true)
      expect(h.proposals).toEqual([])
    })

    it('removes a script when given an empty string', async () => {
      const h = await connect()
      setScript(requestNamed(h, 'Orders'), { postRequestScript: 'orpheus.log(1)' })
      const id = idOf((await h.call('list_collections')).json, 'Orders')
      await h.call('update_request', { requestId: id, testScript: '' })
      expect(requestNamed(h, 'Orders').RequestScript.postRequestScript).toBe('')
    })
  })
})
