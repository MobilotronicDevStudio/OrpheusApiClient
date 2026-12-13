/**
 * The exploration channels, against the ledger sample: the environment's own
 * flag decides whether it may be explored, whatever the renderer asks, and a
 * running exploration can be stopped. Electron is faked: handlers are
 * captured and the sending window records what it is sent.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { IpcChannel } from '@shared/types/ipc'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { PostmanImporter } from '@shared/importExport/postmanConverter'
import type { ExplorationProgress, ExplorationResult } from '@shared/types/explorationTypes'
import { CollectionRuns } from '@/ui/workspace/collectionRuns'
import { SampleApi, startLedgerApi } from '../../mockApi'
import { testScripts } from '../../setup/testScripts'
import { OAuth2Tokens } from '@/backend/api/oauth2Tokens'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const sent: { channel: string; payload: unknown }[] = []
const window = {
  isDestroyed: () => false,
  webContents: { send: (channel: string, payload: unknown) => sent.push({ channel, payload }) },
  once: vi.fn(),
  off: vi.fn(),
}

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  BrowserWindow: { fromWebContents: () => window },
}))

const { ApiHandlers } = await import('@/backend/ipc/apiHandlers')
const { NOT_ALLOWED_MESSAGE } = await import('@/backend/api/invariantExplorer')

function invoke<T = unknown>(channel: IpcChannel, ...args: unknown[]): Promise<T> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`No handler for ${channel}`)
  return Promise.resolve(handler({ sender: {} }, ...args)) as Promise<T>
}

const sample = (file: string) => fs.readFileSync(path.join('samples/ledger', file), 'utf8')
const SUITE = 'ledger-suite-money'

describe('exploration channels', { timeout: 30_000 }, () => {
  let api: SampleApi
  beforeAll(async () => { api = await startLedgerApi('none') })
  afterAll(() => api.stop())

  beforeEach(() => {
    handlers.clear()
    sent.length = 0
    new ApiHandlers(testScripts, new OAuth2Tokens()).register()
  })

  /** The collection and environment as the renderer sends them: plain objects. */
  function payload(allowExploration: boolean) {
    const collection = JSON.parse(ApiCollection.fromJSON(sample('Ledger API.json')).toJSONString())
    const environment = PostmanImporter.importEnvironmentText(sample('Local environment.postman.json'))
    environment.Variables.set('baseUrl', api.url)
    environment.AllowExploration = allowExploration
    return { collection, environment: CollectionRuns.plainEnvironment(environment) }
  }

  /** What the server holds: nothing has reached it when both are empty. */
  async function held(): Promise<number[]> {
    const count = async (route: string) => (await (await fetch(`${api.url}${route}`)).json()).items.length
    return [await count('/accounts'), await count('/transfers')]
  }

  it("refuses an environment that doesn't allow exploration, even when the renderer asks to override it", async () => {
    await fetch(`${api.url}/reset`, { method: 'POST' })
    const { collection, environment } = payload(false)
    const result = await invoke<ExplorationResult>(IpcChannel.EXPLORE_SUITE, collection, environment, {
      suiteId: SUITE, budget: 50, overrideEnvironment: true, runId: 'run-1',
    })
    expect(result.outcome).toBe('error')
    expect(result.error).toBe(NOT_ALLOWED_MESSAGE)
    expect(result.calls).toBe(0)
    expect(await held()).toEqual([0, 0])
  })

  it('takes only a real true as allowing it', async () => {
    const { collection, environment } = payload(false)
    const result = await invoke<ExplorationResult>(IpcChannel.EXPLORE_SUITE, collection, { ...(environment as object), AllowExploration: 'true' }, {
      suiteId: SUITE, budget: 50,
    })
    expect(result.error).toBe(NOT_ALLOWED_MESSAGE)
  })

  it("explores an environment that allows it, reporting progress to the window under the run's id", async () => {
    const { collection, environment } = payload(true)
    const result = await invoke<ExplorationResult>(IpcChannel.EXPLORE_SUITE, collection, environment, {
      suiteId: SUITE, seed: 3, budget: 60, runId: 'run-2',
    })
    expect(result.outcome).toBe('passed')
    expect(result.calls).toBeGreaterThan(0)
    const progress = sent.filter(event => event.channel === IpcChannel.EXPLORE_PROGRESS).map(event => event.payload as ExplorationProgress)
    expect(progress.length).toBeGreaterThan(0)
    expect(progress.every(event => event.runId === 'run-2')).toBe(true)
    expect(await invoke(IpcChannel.STOP_EXPLORATION, 'run-2')).toBe(false)
  })

  it('stops an exploration by its run id', async () => {
    const { collection, environment } = payload(true)
    const running = invoke<ExplorationResult>(IpcChannel.EXPLORE_SUITE, collection, environment, {
      suiteId: SUITE, seed: 3, budget: 100_000, runId: 'run-3',
    })
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0), { timeout: 10_000 })
    expect(await invoke(IpcChannel.STOP_EXPLORATION, 'run-3')).toBe(true)
    const result = await running
    expect(result.outcome).toBe('stopped')
    expect(result.calls).toBeLessThan(100_000)
    expect(await invoke(IpcChannel.STOP_EXPLORATION, 'run-404')).toBe(false)
  })
})
