/**
 * Sending from the app, the session's files, and the egress check, with a
 * fake runner and a fake file layer.
 */
import { describe, expect, it, vi } from 'vitest'
import { CollectionStore, type CollectionFiles } from '@/ui/workspace/collectionStore'
import { WorkspaceSession } from '@/ui/workspace/workspaceSession'
import { EgressCheck } from '@/ui/workspace/egressCheck'
import { RequestSender, type SendView } from '@/ui/workspace/requestSender'
import type { ApiRequestRunner, ApiResponse, RunOptions } from '@shared/api/apiRequestRunner'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ApiGlobals } from '@shared/models/api/apiGlobals'
import { ExecutionPlan } from '@shared/models/api/executionPlan'
import { InvariantSuite } from '@shared/models/api/invariantSuite'
import { IpcChannel } from '@shared/types/ipc'

function fakeFiles(answers: Record<string, unknown> = {}) {
  const calls: [string, ...unknown[]][] = []
  const files: CollectionFiles = {
    async invoke(channel: string, ...args: any[]) {
      calls.push([channel, ...args])
      return channel in answers ? answers[channel] : true
    },
  }
  return { files, calls, of: (channel: string) => calls.filter(call => call[0] === channel) }
}

function request(name: string): ApiRequest {
  const r = new ApiRequest()
  r.Name = name
  r.URL = `https://api.example.com/${name}`
  return r
}

/** A store holding one collection with a folder, as the app would after loading. */
function workspace(files: CollectionFiles) {
  const store = new CollectionStore({ files, reportError: vi.fn() })
  const collection = new ApiCollection('Shop', '', 'col-shop')
  const folder = new ApiCollectionFolder('Orders')
  folder.Requests = [request('list')]
  collection.Requests = [request('top')]
  collection.Folders = [folder]
  store.collections.value = [collection]
  store.currentCollection.value = store.collections.value[0]
  store.dispose()
  const live = store.collections.value[0]
  return { store, collection: live, top: live.Requests[0], list: live.Folders[0].Requests[0] }
}

describe('WorkspaceSession', () => {
  it('loads the globals and the cookies, dropping cookies that expired', async () => {
    const expired = { name: 'old', value: '1', domain: 'a.example.com', path: '/', expiresAt: 1 }
    const fresh = { name: 'sid', value: '2', domain: 'a.example.com', path: '/' }
    const fake = fakeFiles({
      [IpcChannel.LOAD_GLOBALS]: JSON.stringify({ Variables: { region: 'eu' } }),
      [IpcChannel.LOAD_COOKIES]: JSON.stringify({ Cookies: [expired, fresh] }),
    })
    const session = new WorkspaceSession({ files: fake.files, store: workspace(fake.files).store })
    await session.load()
    expect(session.globals.value.Variables.get('region')).toBe('eu')
    expect(session.cookieJar.value.all().map(c => c.name)).toEqual(['sid'])
  })

  it('saves what the user edits', async () => {
    const fake = fakeFiles()
    const session = new WorkspaceSession({ files: fake.files, store: workspace(fake.files).store })
    const next = new ApiGlobals()
    next.Variables.set('a', '1')
    session.replaceGlobals(next)
    await Promise.resolve()
    expect(session.globals.value).toBe(next)
    expect(fake.of(IpcChannel.SAVE_GLOBALS)).toHaveLength(1)
  })

  it('records open tabs by collection, folder path and name, and reopens them', async () => {
    const fake = fakeFiles()
    const { store, top, list } = workspace(fake.files)
    const session = new WorkspaceSession({ files: fake.files, store })
    await session.saveTabs([list, top, request('stranger')].map(r => ({ kind: 'request' as const, request: r })))
    const saved = fake.of(IpcChannel.SAVE_SESSION)[0][1] as string
    expect(JSON.parse(saved)).toEqual({
      tabs: [
        { collectionId: 'col-shop', folderPath: ['Orders'], requestName: 'list', requestId: list.Id },
        { collectionId: 'col-shop', folderPath: [], requestName: 'top', requestId: top.Id },
      ],
      selectedCollectionId: 'col-shop',
    })

    const restored = new WorkspaceSession({ files: fakeFiles({ [IpcChannel.LOAD_SESSION]: saved }).files, store })
    const opened: ApiRequest[] = []
    await restored.restoreTabs({ request: r => opened.push(r), plan: () => {}, suite: () => {} })
    expect(opened.map(r => r.Name)).toEqual(['list', 'top'])
  })

  it('reopens a renamed request by its id, and an old session entry by its path', async () => {
    const fake = fakeFiles()
    const { store, top, list } = workspace(fake.files)
    const saved = JSON.stringify({
      tabs: [
        { collectionId: 'col-shop', folderPath: [], requestName: 'old name', requestId: top.Id },
        { collectionId: 'col-shop', folderPath: ['Orders'], requestName: 'list' },
      ],
    })
    const restored = new WorkspaceSession({ files: fakeFiles({ [IpcChannel.LOAD_SESSION]: saved }).files, store })
    const opened: ApiRequest[] = []
    await restored.restoreTabs({ request: r => opened.push(r), plan: () => {}, suite: () => {} })
    expect(opened).toEqual([top, list])
  })

  it('records plan tabs by id, in tab order with the requests, and skips a deleted plan', async () => {
    const fake = fakeFiles()
    const { store, collection, top } = workspace(fake.files)
    collection.ExecutionPlans = [new ExecutionPlan('Smoke', 'plan-smoke'), new ExecutionPlan('Gone', 'plan-gone')]
    const [smoke, gone] = collection.ExecutionPlans
    const session = new WorkspaceSession({ files: fake.files, store })
    await session.saveTabs([
      { kind: 'plan', collection, plan: smoke },
      { kind: 'request', request: top },
      { kind: 'plan', collection, plan: gone },
    ])
    const saved = fake.of(IpcChannel.SAVE_SESSION)[0][1] as string
    expect(JSON.parse(saved).tabs[0]).toEqual({ kind: 'plan', collectionId: 'col-shop', planId: 'plan-smoke' })

    collection.ExecutionPlans = [smoke]
    const restored = new WorkspaceSession({ files: fakeFiles({ [IpcChannel.LOAD_SESSION]: saved }).files, store })
    const opened: string[] = []
    await restored.restoreTabs({ request: r => opened.push(r.Name), plan: (c, p) => opened.push(`${c.Name}/${p.Name}`), suite: () => {} })
    expect(opened).toEqual(['Shop/Smoke', 'top'])
  })

  it('records suite tabs by id, and skips a deleted suite', async () => {
    const fake = fakeFiles()
    const { store, collection, top } = workspace(fake.files)
    collection.InvariantSuites = [new InvariantSuite('Money', 'suite-money'), new InvariantSuite('Gone', 'suite-gone')]
    const [money, gone] = collection.InvariantSuites
    const session = new WorkspaceSession({ files: fake.files, store })
    await session.saveTabs([
      { kind: 'request', request: top },
      { kind: 'suite', collection, suite: money },
      { kind: 'suite', collection, suite: gone },
    ])
    const saved = fake.of(IpcChannel.SAVE_SESSION)[0][1] as string
    expect(JSON.parse(saved).tabs[1]).toEqual({ kind: 'suite', collectionId: 'col-shop', suiteId: 'suite-money' })

    collection.InvariantSuites = [money]
    const restored = new WorkspaceSession({ files: fakeFiles({ [IpcChannel.LOAD_SESSION]: saved }).files, store })
    const opened: string[] = []
    await restored.restoreTabs({ request: r => opened.push(r.Name), plan: () => {}, suite: (c, s) => opened.push(`${c.Name}/${s.Name}`) })
    expect(opened).toEqual(['top', 'Shop/Money'])
  })

  it('records the variables a script marked secret on their scope', () => {
    const fake = fakeFiles()
    const { store, collection } = workspace(fake.files)
    const session = new WorkspaceSession({ files: fake.files, store })
    const environment = new ApiEnvironment('env', 'Env')
    session.markScriptSecrets({ environment: ['token'], collection: ['key'], globals: ['pin', 'pin'] }, environment, collection)
    expect([environment.Secrets, collection.Secrets, session.globals.value.Secrets]).toEqual([['token'], ['key'], ['pin']])
  })
})

describe('EgressCheck', () => {
  const outgoing = (url: string) => ({ url, method: 'GET', headers: {} })

  it('lets requests to known hosts go without asking', async () => {
    const askUser = vi.fn()
    const check = new EgressCheck({ files: fakeFiles({ [IpcChannel.ASSISTANT_KNOWN_ORIGINS]: ['https://api.example.com'] }).files, secrets: () => [], askUser })
    await check.load()
    expect(await check.guard('r')(outgoing('https://api.example.com/x'))).toBeUndefined()
    expect(askUser).not.toHaveBeenCalled()
  })

  it('asks for a new host, and remembers it when allowed', async () => {
    const fake = fakeFiles()
    const check = new EgressCheck({ files: fake.files, secrets: () => [], askUser: async () => true })
    expect(await check.guard('r')(outgoing('https://new.example.com/x'))).toBeUndefined()
    expect([...check.knownOrigins]).toEqual(['https://new.example.com'])
    expect(fake.of(IpcChannel.ASSISTANT_ADD_KNOWN_ORIGINS)).toEqual([[IpcChannel.ASSISTANT_ADD_KNOWN_ORIGINS, ['https://new.example.com']]])
  })

  it('blocks a new host the user refused', async () => {
    const check = new EgressCheck({ files: fakeFiles().files, secrets: () => [], askUser: async () => false })
    expect(await check.guard('r')(outgoing('https://evil.example.com/x'))).toMatch(/evil\.example\.com/)
    expect(check.knownOrigins.size).toBe(0)
  })

  it('remembers each origin once', () => {
    const fake = fakeFiles()
    const check = new EgressCheck({ files: fake.files, secrets: () => [], askUser: async () => true })
    check.remember(['https://a.example.com/1', 'https://a.example.com/2', null, 'not a url'])
    check.remember(['https://a.example.com/3'])
    expect(fake.of(IpcChannel.ASSISTANT_ADD_KNOWN_ORIGINS)).toHaveLength(1)
  })
})

describe('RequestSender', () => {
  function setup(response: Partial<ApiResponse> = {}, influenced = false) {
    const fake = fakeFiles()
    const ws = workspace(fake.files)
    const session = new WorkspaceSession({ files: fake.files, store: ws.store })
    const sent: { request: ApiRequest; environment?: ApiEnvironment; options: RunOptions }[] = []
    const runner = {
      run: vi.fn(async (r: ApiRequest, environment?: ApiEnvironment, options: RunOptions = {}) => {
        sent.push({ request: r, environment, options })
        return { success: true, status: 200, statusText: 'OK', headers: {}, resolvedRequest: { url: r.URL, method: 'GET', headers: {} }, ...response } as ApiResponse
      }),
    } as unknown as ApiRequestRunner
    const view: SendView = { setLoading: vi.fn(), setResponse: vi.fn() }
    const environment = new ApiEnvironment('env', 'Env')
    const egress = new EgressCheck({ files: fake.files, secrets: () => [], askUser: async () => true })
    const cancel = vi.fn(async () => true)
    const persistEnvironment = vi.fn(async () => {})
    const sender = new RequestSender({
      runner, cancel, store: ws.store, session, egress, oauth: {} as never,
      view: () => view, environmentFor: () => environment, assistantHasInfluence: () => influenced,
      appSecrets: () => [{ name: 'token', value: 'secret-value' }], persistEnvironment,
    })
    return { ...ws, fake, sender, sent, view, environment, egress, cancel, persistEnvironment, session }
  }

  it('sends with the request\'s collection, folders and environment, and shows the response', async () => {
    const t = setup()
    await t.sender.send(t.list)
    const { options, environment } = t.sent[0]
    expect(options.collection).toBe(t.collection)
    expect(options.folderPath?.map(f => f.Name)).toEqual(['Orders'])
    expect(options.requestId).toMatch(/^req-/)
    expect(options.beforeSend).toBeUndefined()
    expect(environment).toBe(t.environment)
    expect(t.view.setLoading).toHaveBeenCalledWith(t.list, true)
    expect(t.view.setResponse).toHaveBeenCalledWith(t.list, expect.objectContaining({ status: 200 }))
    expect(t.sender.lastResponse(t.list)?.status).toBe(200)
    expect([...t.egress.knownOrigins]).toEqual(['https://api.example.com'])
  })

  it('checks every send and remembers nothing while the assistant has influence', async () => {
    const t = setup({}, true)
    await t.sender.send(t.top)
    expect(t.sent[0].options.beforeSend).toBeTypeOf('function')
    expect(t.egress.knownOrigins.size).toBe(0)
  })

  it('hides secrets from the scripts of a request the assistant changed', async () => {
    const t = setup()
    t.top.AssistantEdited = true
    expect(t.sender.runOptionsFor(t.top).secrets).toEqual([{ name: 'token', value: 'secret-value' }])
    expect(t.sender.runOptionsFor(t.list).secrets).toBeUndefined()
  })

  it('saves only what the scripts changed, and the cookies when some were set', async () => {
    const t = setup({ dirtyScopes: ['globals', 'environment', 'collection'], cookies: [{ name: 'a', value: '1', httpOnly: false, secure: false }] })
    await t.sender.send(t.top)
    expect(t.fake.of(IpcChannel.SAVE_COOKIES)).toHaveLength(1)
    expect(t.fake.of(IpcChannel.SAVE_GLOBALS)).toHaveLength(1)
    expect(t.persistEnvironment).toHaveBeenCalledWith(t.environment)
    expect(t.fake.of(IpcChannel.SAVE_COLLECTION_TO_DISK)).toHaveLength(1)

    const quiet = setup()
    await quiet.sender.send(quiet.top)
    // Only the host is remembered; nothing is saved.
    expect(quiet.fake.calls.map(call => call[0])).toEqual([IpcChannel.ASSISTANT_ADD_KNOWN_ORIGINS])
  })

  it('cancels a send in flight by its id', async () => {
    const t = setup()
    let release!: () => void
    ;(t.sent as unknown[]).length = 0
    const runner = (t.sender as any).options.runner
    runner.run.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ success: true, status: 200, headers: {} }) }))
    const sending = t.sender.send(t.top)
    await t.sender.cancel(t.top)
    release()
    await sending
    expect(t.cancel).toHaveBeenCalledWith(expect.stringMatching(/^req-/))
    await t.sender.cancel(t.top)
    expect(t.cancel).toHaveBeenCalledTimes(1)
  })

  it('sends the assistant\'s copy, shows the response on the request, and clears loading', async () => {
    const t = setup()
    const copy = ApiRequest.fromJSON(t.list.toJSONString())
    const environment = new ApiEnvironment('other', 'Other')
    await t.sender.sendForAssistant(copy, t.list, t.collection, environment)
    expect(t.sent[0].request).toBe(copy)
    expect(t.sent[0].environment).toBe(environment)
    expect(t.sent[0].options.requestId).toBeUndefined()
    expect(t.sent[0].options.folderPath?.map(f => f.Name)).toEqual(['Orders'])
    expect(t.view.setResponse).toHaveBeenCalledWith(t.list, expect.anything())
    expect(t.view.setLoading).toHaveBeenLastCalledWith(t.list, false)
  })
})
