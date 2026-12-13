/**
 * How a collection run orders, repeats, limits and reports its requests.
 * The executor is faked, so each case controls every response.
 */
import { describe, expect, it } from 'vitest'
import { runCollection } from '@/backend/api/collectionRunner'
import type { RequestExecutor } from '@shared/api/requestExecutor'
import type { OutgoingRequest } from '@shared/api/apiRequestRunner'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { BearerAuthConfig, InheritAuthConfig } from '@shared/authentication/authConfig'
import { ValueOrVariable } from '@shared/common/valueOrVariable'
import { inProcessScripts } from '@shared/scripting/scriptRunner'
import type { CollectionRunProgress } from '@shared/types/collectionRunTypes'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { ExecutionPlan, type ExecutionPlanStep } from '@shared/models/api/executionPlan'
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon'
import { setScript } from '../../scriptHelpers'

/** An executor that answers by path, and records what it was sent and how many ran at once. */
function fakeExecutor(statusFor: (path: string) => number = () => 200, delayMs = 0) {
  const sent: OutgoingRequest[] = []
  let inFlight = 0
  let maxInFlight = 0
  const requests = {
    execute: async (resolved: OutgoingRequest) => {
      sent.push({ ...resolved, headers: { ...resolved.headers } })
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs))
      inFlight--
      const status = statusFor(new URL(resolved.url).pathname)
      return { success: status < 400, status, statusText: String(status), headers: {} }
    },
  } as unknown as RequestExecutor
  return { requests, sent, maxInFlight: () => maxInFlight }
}

function request(name: string, path = `/${name}`): ApiRequest {
  const r = new ApiRequest()
  r.Name = name
  r.URL = `https://api.example.com${path}`
  return r
}

function folder(name: string, requests: ApiRequest[], folders: ApiCollectionFolder[] = []): ApiCollectionFolder {
  const f = new ApiCollectionFolder(name)
  f.Requests = requests
  f.Folders = folders
  return f
}

/** Shop: top, Orders/[list, Archive/[old]], Users/[me] */
function shop(): ApiCollection {
  const collection = new ApiCollection('Shop', '', 'col-shop')
  collection.Requests = [request('top')]
  collection.Folders = [folder('Orders', [request('list')], [folder('Archive', [request('old')])]), folder('Users', [request('me')])]
  return collection
}

const engine = (requests: RequestExecutor) => ({ requests, scripts: inProcessScripts })

describe('collection runs', () => {
  it('runs a collection depth-first, a container before its folders', async () => {
    const { requests } = fakeExecutor()
    const run = await runCollection(shop(), undefined, { mode: 'serial' }, engine(requests))
    expect(run.results.map(r => [r.requestName, r.folderPath])).toEqual([
      ['top', []], ['list', ['Orders']], ['old', ['Orders', 'Archive']], ['me', ['Users']],
    ])
    expect([run.totalRequests, run.passed, run.failed, run.skipped, run.iterations]).toEqual([4, 4, 0, 0, 1])
  })

  it('names an unnamed request by its position', async () => {
    const collection = shop()
    collection.Requests[0].Name = ''
    const run = await runCollection(collection, undefined, { mode: 'serial' }, engine(fakeExecutor().requests))
    expect(run.results[0].requestName).toBe('Request 1')
  })

  it('runs one folder with the auth of the folders above it', async () => {
    const collection = shop()
    collection.Folders[0].Auth = new BearerAuthConfig(ValueOrVariable.fromValue('orders-token'))
    collection.Folders[0].Folders[0].Requests[0].Auth = new InheritAuthConfig()
    const { requests, sent } = fakeExecutor()
    const run = await runCollection(collection, undefined, { mode: 'serial', folderPath: ['Orders', 'Archive'] }, engine(requests))
    expect(run.results.map(r => r.requestName)).toEqual(['old'])
    expect(run.folderPath).toEqual(['Orders', 'Archive'])
    expect(sent[0].headers.Authorization).toBe('Bearer orders-token')
  })

  it('runs the whole collection when the folder no longer exists', async () => {
    const run = await runCollection(shop(), undefined, { mode: 'serial', folderPath: ['Gone'] }, engine(fakeExecutor().requests))
    expect(run.results).toHaveLength(4)
    expect(run.folderPath).toBeUndefined()
  })

  it('skips the rest after a failure when asked to', async () => {
    const progress: CollectionRunProgress[] = []
    const { requests } = fakeExecutor(path => (path === '/list' ? 500 : 200))
    const run = await runCollection(shop(), undefined, { mode: 'serial', stopOnFirstFailure: true }, engine(requests), p => progress.push(p))
    expect(run.results.map(r => [r.requestName, r.skipped, r.skipReason])).toEqual([
      ['top', false, undefined], ['list', false, undefined],
      ['old', true, 'Stopped after previous failure'], ['me', true, 'Stopped after previous failure'],
    ])
    expect([run.passed, run.failed, run.skipped]).toEqual([1, 1, 2])
    expect(progress.map(p => p.progress)).toEqual([
      { completed: 1, total: 4, passed: 1, failed: 0, skipped: 0 },
      { completed: 2, total: 4, passed: 1, failed: 1, skipped: 0 },
      { completed: 3, total: 4, passed: 1, failed: 1, skipped: 1 },
      { completed: 4, total: 4, passed: 1, failed: 1, skipped: 2 },
    ])
  })

  it('repeats the selection for each iteration, with unique indices', async () => {
    const run = await runCollection(shop(), undefined, { mode: 'serial', folderPath: ['Users'], iterations: 3 }, engine(fakeExecutor().requests))
    expect(run.results.map(r => [r.index, r.iteration])).toEqual([[0, 0], [1, 1], [2, 2]])
    expect(run.iterations).toBe(3)
  })

  it('runs once per data row, the row overriding the request', async () => {
    const collection = shop()
    const me = collection.Folders[1].Requests[0]
    me.URL = 'https://api.example.com/users/{{id}}'
    me.Variables.set('id', 'default')
    const { requests, sent } = fakeExecutor()
    const run = await runCollection(collection, undefined, {
      mode: 'serial', folderPath: ['Users'], iterations: 5, dataRows: [{ id: 'a' }, { id: 'b' }],
    }, engine(requests))
    expect(sent.map(s => new URL(s.url).pathname)).toEqual(['/users/a', '/users/b'])
    expect(run.iterations).toBe(2)
  })

  it('carries what a test script set to the requests after it, in a serial run', async () => {
    const collection = new ApiCollection('Chain', '', 'col-chain')
    const login = request('login')
    setScript(login, { postRequestScript: 'orpheus.variables.set("token", "t-123")' })
    const me = request('me')
    me.Headers.set('Authorization', 'Bearer {{token}}')
    collection.Requests = [login, me]
    const { requests, sent } = fakeExecutor()
    await runCollection(collection, undefined, { mode: 'serial' }, engine(requests))
    expect(sent[1].headers.Authorization).toBe('Bearer t-123')
  })

  it('sends at most the concurrency limit at once in a parallel run', async () => {
    const collection = new ApiCollection('Many', '', 'col-many')
    collection.Requests = Array.from({ length: 12 }, (_, i) => request(`r${i}`))
    const { requests, maxInFlight } = fakeExecutor(path => (path === '/r5' ? 500 : 200), 15)
    const progress: CollectionRunProgress[] = []
    const run = await runCollection(collection, undefined, { mode: 'parallel', concurrency: 3 }, engine(requests), p => progress.push(p))

    expect(maxInFlight()).toBe(3)
    expect(run.results.map(r => r.requestName)).toEqual(collection.Requests.map(r => r.Name))
    expect([run.passed, run.failed, run.skipped]).toEqual([11, 1, 0])
    expect(progress.at(-1)?.progress).toEqual({ completed: 12, total: 12, passed: 11, failed: 1, skipped: 0 })
  })

  it('keeps the concurrency between 1 and 20', async () => {
    const collection = new ApiCollection('Many', '', 'col-many')
    collection.Requests = Array.from({ length: 30 }, (_, i) => request(`r${i}`))
    const high = fakeExecutor(() => 200, 5)
    await runCollection(collection, undefined, { mode: 'parallel', concurrency: 100 }, engine(high.requests))
    expect(high.maxInFlight()).toBe(20)
    const low = fakeExecutor(() => 200, 5)
    await runCollection(collection, undefined, { mode: 'parallel', concurrency: 0 }, engine(low.requests))
    expect(low.maxInFlight()).toBe(1)
  })

  it('blocks a request to an origin outside the allowed set', async () => {
    const collection = new ApiCollection('Egress', '', 'col-egress')
    collection.Requests = [request('ok'), request('away')]
    collection.Requests[1].URL = 'https://elsewhere.example.com/x'
    const { requests, sent } = fakeExecutor()
    const run = await runCollection(collection, undefined, {
      mode: 'serial', egress: { allowedOrigins: ['https://api.example.com'], secrets: [] },
    }, engine(requests))
    expect(sent.map(s => s.url)).toEqual(['https://api.example.com/ok'])
    expect(run.results[1].response.blocked).toBe(true)
  })
})

/** The requests and folders of {@link shop}, by name. */
function shopParts(collection: ApiCollection) {
  const [orders, users] = collection.Folders
  return {
    top: collection.Requests[0], orders, archive: orders.Folders[0],
    list: orders.Requests[0], old: orders.Folders[0].Requests[0], me: users.Requests[0],
  }
}

function plan(steps: ExecutionPlanStep[], configure: (plan: ExecutionPlan) => void = () => {}): ExecutionPlan {
  const p = new ExecutionPlan('Smoke', 'plan-1')
  p.Steps = steps
  configure(p)
  return p
}

const step = ExecutionPlan.newStep

describe('execution plan runs', () => {
  it('runs the steps in their order, each repeat in turn, a folder as a whole', async () => {
    const collection = shop()
    const { top, orders, me } = shopParts(collection)
    const smoke = plan([step('request', me.Id), { ...step('folder', orders.Id), Repeat: 2 }, step('request', top.Id), step('request', me.Id)])
    const run = await runCollection(collection, undefined, ExecutionPlanCommon.runOptions(smoke), engine(fakeExecutor().requests))
    expect(run.results.map(r => [r.requestName, r.stepIndex, r.repeat])).toEqual([
      ['me', 0, 1], ['list', 1, 1], ['old', 1, 1], ['list', 1, 2], ['old', 1, 2], ['top', 2, 1], ['me', 3, 1],
    ])
    expect(run.results[2].folderPath).toEqual(['Orders', 'Archive'])
    expect([run.planId, run.planName, run.totalRequests, run.folderPath]).toEqual(['plan-1', 'Smoke', 7, undefined])
  })

  it('applies the auth of the folders above a request step', async () => {
    const collection = shop()
    const { orders, old } = shopParts(collection)
    orders.Auth = new BearerAuthConfig(ValueOrVariable.fromValue('orders-token'))
    old.Auth = new InheritAuthConfig()
    const { requests, sent } = fakeExecutor()
    await runCollection(collection, undefined, { mode: 'serial', plan: ExecutionPlanCommon.selection(plan([step('request', old.Id)])) }, engine(requests))
    expect(sent[0].headers.Authorization).toBe('Bearer orders-token')
  })

  it('takes the plan over a folder path', async () => {
    const collection = shop()
    const { top } = shopParts(collection)
    const run = await runCollection(collection, undefined, {
      mode: 'serial', folderPath: ['Users'], plan: ExecutionPlanCommon.selection(plan([step('request', top.Id)])),
    }, engine(fakeExecutor().requests))
    expect(run.results.map(r => r.requestName)).toEqual(['top'])
    expect(run.folderPath).toBeUndefined()
  })

  it.each(['serial', 'parallel'] as const)('skips a step whose target is gone, without stopping a %s run', async mode => {
    const collection = shop()
    const { top, me } = shopParts(collection)
    const smoke = plan([
      step('request', top.Id), step('request', 'gone', 'Deleted request'), step('folder', 'gone'),
      { ...step('request', me.Id), Enabled: false }, step('request', me.Id),
    ], p => { p.Settings.StopOnFirstFailure = true })
    const { requests, sent } = fakeExecutor()
    const run = await runCollection(collection, undefined, { ...ExecutionPlanCommon.runOptions(smoke), mode }, engine(requests))
    expect(run.results.map(r => [r.requestName, r.skipped, r.skipReason, r.stepIndex])).toEqual([
      ['top', false, undefined, 0],
      ['Deleted request', true, 'Request no longer exists', 1],
      ['Missing folder', true, 'Folder no longer exists', 2],
      ['me', false, undefined, 4],
    ])
    expect(sent).toHaveLength(2)
    expect([run.passed, run.failed, run.skipped]).toEqual([2, 0, 2])
  })

  it('resolves plan variables above the environment and below the request', async () => {
    const collection = shop()
    const { top, me } = shopParts(collection)
    top.URL = 'https://api.example.com/{{who}}/{{env}}/{{col}}'
    me.URL = 'https://api.example.com/{{who}}'
    me.Variables.set('who', 'request')
    collection.Variables.set('col', 'collection')
    collection.Variables.set('who', 'collection')
    const environment = new ApiEnvironment('env-1', 'Local')
    environment.Variables.set('who', 'environment')
    environment.Variables.set('env', 'environment')
    const smoke = plan([step('request', top.Id), step('request', me.Id)], p => p.Variables.set('who', 'plan'))
    const { requests, sent } = fakeExecutor()
    await runCollection(collection, environment, ExecutionPlanCommon.runOptions(smoke), engine(requests))
    expect(sent.map(s => new URL(s.url).pathname)).toEqual(['/plan/environment/collection', '/request'])
  })

  it('lets a data row win over the plan variables', async () => {
    const collection = shop()
    const { me } = shopParts(collection)
    me.URL = 'https://api.example.com/{{id}}'
    const smoke = plan([step('request', me.Id)], p => {
      p.Variables.set('id', 'plan')
      p.DataRows = [{ id: 'row-1' }, { other: 1 }]
    })
    const { requests, sent } = fakeExecutor()
    await runCollection(collection, undefined, ExecutionPlanCommon.runOptions(smoke), engine(requests))
    expect(sent.map(s => new URL(s.url).pathname)).toEqual(['/row-1', '/plan'])
  })

  it('carries plan variables a script sets to later requests, and saves none of them', async () => {
    const collection = shop()
    const { top, me } = shopParts(collection)
    setScript(top, { postRequestScript: 'orpheus.planVariables.set("token", "t-1", { secret: true }); orpheus.environment.set("seen", "yes")' })
    me.Headers.set('Authorization', 'Bearer {{token}}')
    const environment = new ApiEnvironment('env-1', 'Local')
    const smoke = plan([step('request', top.Id), step('request', me.Id)], p => p.Variables.set('base', 'x'))
    const { requests, sent } = fakeExecutor()
    const run = await runCollection(collection, environment, ExecutionPlanCommon.runOptions(smoke), engine(requests))
    expect(sent[1].headers.Authorization).toBe('Bearer t-1')
    expect(run.variableChanges).toEqual({ environment: { seen: 'yes' } })
    expect(smoke.Variables.items).toEqual({ base: 'x' })
  })

  it('tells a script outside a plan that plan variables are not there', async () => {
    const collection = shop()
    const { top } = shopParts(collection)
    setScript(top, { postRequestScript: 'orpheus.planVariables.set("a", 1)' })
    const run = await runCollection(collection, undefined, { mode: 'serial' }, engine(fakeExecutor().requests))
    expect(JSON.stringify(run.results[0].response.testScriptResult)).toContain('not running in an execution plan')
  })

  it('waits the delay between serial sends, but not before the first or for skipped steps', async () => {
    const collection = shop()
    const { top, me } = shopParts(collection)
    const waits: number[] = []
    const smoke = plan([step('request', top.Id), step('request', 'gone'), step('request', me.Id), step('request', me.Id)], p => { p.Settings.DelayMs = 150 })
    await runCollection(collection, undefined, ExecutionPlanCommon.runOptions(smoke), {
      ...engine(fakeExecutor().requests), sleep: async (ms: number) => { waits.push(ms) },
    })
    expect(waits).toEqual([150, 150])
  })

  it('starts parallel requests at least the delay apart', async () => {
    const starts: number[] = []
    let clock = 0
    const requests = {
      execute: async () => {
        starts.push(clock)
        return { success: true, status: 200, statusText: 'OK', headers: {} }
      },
    } as unknown as RequestExecutor
    await runCollection(shop(), undefined, { mode: 'parallel', concurrency: 4, delayMs: 100 }, {
      ...engine(requests), sleep: async (ms: number) => { clock += ms },
    })
    expect(starts).toHaveLength(4)
    expect(Math.max(...starts)).toBeGreaterThanOrEqual(300)
  })

  it('names the run in every progress event', async () => {
    const collection = shop()
    const { me } = shopParts(collection)
    const progress: CollectionRunProgress[] = []
    await runCollection(collection, undefined, { ...ExecutionPlanCommon.runOptions(plan([step('request', me.Id)])), runId: 'run-7' },
      engine(fakeExecutor().requests), p => progress.push(p))
    expect(progress.map(p => [p.runId, p.stepIndex, p.repeat])).toEqual([['run-7', 0, 1]])
  })
})
