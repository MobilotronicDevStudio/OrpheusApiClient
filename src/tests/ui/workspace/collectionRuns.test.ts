/**
 * Running a collection from the app: what goes to the main process, and how
 * what the run changed is adopted. The file layer is faked.
 */
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { CollectionStore, type CollectionFiles } from '@/ui/workspace/collectionStore'
import { WorkspaceSession } from '@/ui/workspace/workspaceSession'
import { EgressCheck } from '@/ui/workspace/egressCheck'
import { CollectionRuns, type CollectionRunRequest } from '@/ui/workspace/collectionRuns'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { OAuth2AuthConfig } from '@shared/authentication/authConfig'
import { oauthConfigKey } from '@shared/api/cachingOAuth2Provider'
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon'
import { ExecutionPlan } from '@shared/models/api/executionPlan'
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon'
import { IpcChannel } from '@shared/types/ipc'
import type { CollectionRunResult } from '@shared/types/collectionRunTypes'

function request(name: string, url = `https://api.example.com/${name}`): ApiRequest {
  const r = new ApiRequest()
  r.Name = name
  r.URL = url
  return r
}

function setup(result: Partial<CollectionRunResult> = {}, influenced = false, approve = true) {
  const calls: [string, ...any[]][] = []
  const files: CollectionFiles = {
    async invoke(channel: string, ...args: any[]) {
      calls.push([channel, ...args])
      if (channel === IpcChannel.RUN_COLLECTION) return { results: [], ...result }
      if (channel === IpcChannel.SAVE_COLLECTION_TO_DISK) return `managed/${args[0]}.json`
      return true
    },
  }
  const store = new CollectionStore({ files, reportError: vi.fn() })
  const collection = new ApiCollection('Shop', '', 'col-shop')
  const folder = new ApiCollectionFolder('Orders')
  folder.Requests = [request('list'), request('away', 'https://elsewhere.example.com/x')]
  collection.Requests = [request('top')]
  collection.Folders = [folder]
  store.collections.value = [collection]
  store.dispose()
  const live = store.collections.value[0]
  const session = new WorkspaceSession({ files, store })
  const egress = new EgressCheck({ files, secrets: () => [], askUser: async () => true })
  egress.remember(['https://api.example.com'])
  calls.length = 0
  const approveHosts = vi.fn(async () => approve)
  const persistEnvironment = vi.fn(async () => {})
  const runs = new CollectionRuns({
    files, store, session, egress,
    assistantHasInfluence: () => influenced,
    appSecrets: () => [{ name: 'token', value: 'secret' }],
    requestsUnder: (c, path) => CollectionTreeCommon.requestsUnder(path?.length ? CollectionTreeCommon.containerAt(c, path)! : c),
    destinationOf: r => new URL(r.URL).origin,
    approveHosts,
    persistEnvironment,
  })
  const of = (channel: string) => calls.filter(call => call[0] === channel)
  return { runs, collection: live, session, egress, approveHosts, persistEnvironment, of }
}

const basic = (overrides: Partial<CollectionRunRequest> = {}): CollectionRunRequest =>
  ({ mode: 'serial', environment: null, iterations: 1, dataRows: [], stopOnFirstFailure: false, ...overrides })

describe('CollectionRuns', () => {
  it('counts the requests a run will send', () => {
    const { runs, collection } = setup()
    expect(runs.expectedCount(collection, basic())).toBe(3)
    expect(runs.expectedCount(collection, basic({ folderPath: ['Orders'], iterations: 4 }))).toBe(8)
    expect(runs.expectedCount(collection, basic({ dataRows: [{}, {}, {}] }))).toBe(9)
    expect(runs.expectedCount(collection, basic({ folderPath: ['Gone'] }))).toBe(0)
  })

  it('sends the run to the main process as plain data', async () => {
    const { runs, collection, session, of } = setup()
    session.globals.value.Variables.set('region', 'eu')
    const environment = new ApiEnvironment('env', 'Env')
    environment.Variables.set('base', 'x')
    environment.Secrets = ['base']
    await runs.run(collection, basic({ environment, folderPath: ['Orders'], dataRows: [{ id: 1 }] }))

    const [, collectionData, environmentData, options] = of(IpcChannel.RUN_COLLECTION)[0]
    expect(collectionData.Id).toBe('col-shop')
    expect(environmentData).toEqual({ Id: 'env', Name: 'Env', Variables: { items: { base: 'x' } }, Secrets: ['base'], AllowExploration: false })
    expect(options).toEqual({
      mode: 'serial', iterations: 1, dataRows: [{ id: 1 }], stopOnFirstFailure: false,
      folderPath: ['Orders'], globals: { region: 'eu' }, cookies: [],
    })
  })

  it('sends a folder chosen in the sidebar as a plain array, which can cross to the main process', async () => {
    const { runs, collection, of } = setup()
    const chosen = ref<string[] | null>(['Orders'])
    await runs.run(collection, basic({ folderPath: chosen.value ?? undefined }))

    const options = of(IpcChannel.RUN_COLLECTION)[0][3]
    expect(options.folderPath).toEqual(['Orders'])
    expect(() => structuredClone(options)).not.toThrow()
  })

  it('runs a plan, counting and approving only what its steps reach', async () => {
    const { runs, collection, approveHosts, of } = setup({}, true)
    const [list, away] = collection.Folders[0].Requests
    const plan = new ExecutionPlan('Smoke', 'plan-1')
    plan.Steps = [{ ...ExecutionPlan.newStep('request', list.Id), Repeat: 2 }, ExecutionPlan.newStep('request', 'gone')]
    plan.Variables.set('user', 'ada')
    const selection = ExecutionPlanCommon.selection(plan)
    expect(runs.expectedCount(collection, basic({ plan: selection, iterations: 2 }))).toBe(6)

    await runs.run(collection, basic({ plan: selection, concurrency: 3, delayMs: 50, runId: 'run-1' }))
    expect(approveHosts).not.toHaveBeenCalled()
    const options = of(IpcChannel.RUN_COLLECTION)[0][3]
    expect(options).toMatchObject({ concurrency: 3, delayMs: 50, runId: 'run-1', plan: { id: 'plan-1', name: 'Smoke', variables: { user: 'ada' } } })
    expect(options.plan.steps).toHaveLength(2)

    plan.Steps = [ExecutionPlan.newStep('request', away.Id)]
    await runs.run(collection, basic({ plan: ExecutionPlanCommon.selection(plan) }))
    expect(approveHosts).toHaveBeenCalledWith(collection, ['https://elsewhere.example.com'])
  })

  it('remembers the hosts a run reached, and keeps the run', async () => {
    const result = { results: [{ response: { resolvedRequest: { url: 'https://new.example.com/a' } } }] } as any
    const { runs, collection, egress } = setup(result)
    await runs.run(collection, basic())
    expect(egress.knownOrigins.has('https://new.example.com')).toBe(true)
    expect(runs.lastRun(collection)?.results).toHaveLength(1)
  })

  it('asks about new hosts up front while the assistant has influence', async () => {
    const { runs, collection, approveHosts, of } = setup({}, true)
    await runs.run(collection, basic())
    expect(approveHosts).toHaveBeenCalledWith(collection, ['https://elsewhere.example.com'])
    expect(of(IpcChannel.RUN_COLLECTION)[0][3].egress).toEqual({
      allowedOrigins: ['https://api.example.com', 'https://elsewhere.example.com'],
      secrets: [{ name: 'token', value: 'secret' }],
    })
  })

  it('leaves a refused host out of the allowed ones', async () => {
    const { runs, collection, of } = setup({}, true, false)
    await runs.run(collection, basic())
    expect(of(IpcChannel.RUN_COLLECTION)[0][3].egress.allowedOrigins).toEqual(['https://api.example.com'])
  })

  it('adopts the cookies, variables and secret flags the run changed', async () => {
    const environment = new ApiEnvironment('env', 'Env')
    environment.Variables.set('stale', '1')
    const { runs, collection, session, persistEnvironment, of } = setup({
      cookies: [{ name: 'sid', value: 'abc', domain: 'api.example.com', path: '/' }] as any,
      variableChanges: {
        environment: { token: 't' },
        collection: { orderId: 'o1' },
        globals: { region: 'us' },
        secrets: { environment: ['token'] },
      },
    })
    session.globals.value.Secrets = ['keep']
    await runs.run(collection, basic({ environment }))

    expect(session.cookieJar.value.all().map(c => c.name)).toEqual(['sid'])
    expect(of(IpcChannel.SAVE_COOKIES)).toHaveLength(1)
    expect(environment.Variables.items).toEqual({ token: 't' })
    expect(environment.Secrets).toEqual(['token'])
    expect(persistEnvironment).toHaveBeenCalledWith(environment)
    expect(collection.Variables.get('orderId')).toBe('o1')
    expect(session.globals.value.Variables.get('region')).toBe('us')
    expect(session.globals.value.Secrets).toEqual(['keep'])
    expect(of(IpcChannel.SAVE_GLOBALS)).toHaveLength(1)
  })

  it('stores the OAuth tokens the run got on their configurations', async () => {
    // The key depends only on the configuration, so it is known before the run.
    const token = { accessToken: 'fresh', tokenType: 'Bearer' }
    const { runs, collection, of } = setup({ oauthTokens: [{ configKey: oauthConfigKey(new OAuth2AuthConfig()), token }] } as any)
    collection.Folders[0].Requests[0].Auth = new OAuth2AuthConfig()
    await runs.run(collection, basic())
    expect((collection.Folders[0].Requests[0].Auth as OAuth2AuthConfig).token).toEqual(token)
    expect(of(IpcChannel.SAVE_COLLECTION_TO_DISK)).toHaveLength(1)
  })
})
