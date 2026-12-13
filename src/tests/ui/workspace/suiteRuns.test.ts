import { describe, expect, it, vi } from 'vitest'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { InvariantSuite } from '@shared/models/api/invariantSuite'
import { IpcChannel } from '@shared/types/ipc'
import type { ExplorationProgress, ExplorationResult } from '@shared/types/explorationTypes'
import { RequestFormMapper } from '@/ui/workspace/requestForm'
import { WorkspaceTabs } from '@/ui/workspace/workspaceTabs'
import { SuiteRuns } from '@/ui/workspace/suiteRuns'

const mapper = new RequestFormMapper({ defaultBodyName: () => 'Default', newVersionName: () => 'Version' })

function result(outcome: ExplorationResult['outcome'] = 'passed'): ExplorationResult {
  return { suiteId: 'suite-1', suiteName: 'Money', collectionName: 'Bank', seed: 1, outcome, calls: 10, sequences: 1, rulesChecked: 10, durationMs: 500, replayed: [] }
}

function setup(options: { egress?: boolean; answer?: (options: any) => Promise<ExplorationResult> } = {}) {
  const open = ApiRequest.fromObject({ Name: 'open', URL: 'http://localhost/accounts' })
  const collection = new ApiCollection('Bank', '', 'col-bank')
  collection.Requests = [open]
  const suite = new InvariantSuite('Money', 'suite-1')
  suite.Actions = [InvariantSuite.newAction(open.Id)]
  collection.InvariantSuites = [suite]

  const local = new ApiEnvironment('env-local', 'Local')
  local.AllowExploration = true
  let onProgress: ((event: unknown, progress: ExplorationProgress) => void) | null = null
  const calls: { channel: string; args: any[] }[] = []
  const invoke = vi.fn(async (channel: string, ...args: any[]) => {
    calls.push({ channel, args })
    if (channel !== IpcChannel.EXPLORE_SUITE) return true
    const runId = args[2].runId
    onProgress?.(null, { runId, phase: 'exploring', calls: 4, budget: 500, sequences: 1, rulesChecked: 4 })
    onProgress?.(null, { runId: 'someone-else', phase: 'shrinking', calls: 99, budget: 1, sequences: 9, rulesChecked: 9 })
    return options.answer ? options.answer(args[2]) : result()
  })
  const egressOf = vi.fn(async () => options.egress ? { allowedOrigins: ['http://localhost'], secrets: [] } : undefined)
  const runs = new SuiteRuns({
    files: { invoke } as never,
    runs: { egressOf, plainGlobals: () => ({ region: 'eu' }) },
    listen: (channel, handler) => {
      expect(channel).toBe(IpcChannel.EXPLORE_PROGRESS)
      onProgress = handler
      return () => { onProgress = null }
    },
    environmentOf: () => ({ environment: local, missing: false }),
  })
  const tabs = new WorkspaceTabs({ mapper, onClosed: () => {} })
  const tab = tabs.openSuite(collection, suite)
  return { runs, tab, suite, collection, calls, egressOf, isListening: () => onProgress !== null }
}

describe('SuiteRuns', () => {
  it('explores the suite as edited, with the environment flag and globals, never asking to override', async () => {
    const { runs, tab, calls, isListening } = setup()
    tab.draft.addRule('edited').Code = 'orpheus.expect(1).toBe(1)'
    await runs.run(tab)

    const [collectionData, environment, options] = calls.find(call => call.channel === IpcChannel.EXPLORE_SUITE)!.args
    expect(collectionData.InvariantSuites[0].Rules).toEqual([expect.objectContaining({ Name: 'edited', Code: 'orpheus.expect(1).toBe(1)' })])
    expect(environment).toMatchObject({ Id: 'env-local', AllowExploration: true })
    expect(options).toEqual({ suiteId: 'suite-1', globals: { region: 'eu' }, runId: expect.any(String) })
    expect('overrideEnvironment' in options).toBe(false)
    expect(tab.results.status).toBe('done')
    expect(isListening()).toBe(false)
    expect(runs.isRunning(tab.suite)).toBe(false)
  })

  it("shows only its own run's progress while it runs", async () => {
    let seen: ExplorationProgress | null = null
    const { runs, tab } = setup({ answer: async () => { seen = tab.results.progress; return result() } })
    await runs.run(tab)
    expect(seen).toMatchObject({ phase: 'exploring', calls: 4 })
  })

  it('replays the failures given in place of the saved ones, and passes the egress allow-list', async () => {
    const { runs, tab, calls, egressOf } = setup({ egress: true })
    const failure = { Id: 'f', Rule: 'money', Steps: [], Seed: 2, FoundAt: '' }
    await runs.run(tab, { replayOnly: true, failures: [failure] })
    const [collectionData, , options] = calls[0].args
    expect(collectionData.InvariantSuites[0].SavedFailures).toEqual([failure])
    expect(options).toMatchObject({ replayOnly: true, egress: { allowedOrigins: ['http://localhost'] } })
    expect(egressOf).toHaveBeenCalledWith(tab.collection, [tab.collection.Requests[0]], expect.objectContaining({ Id: 'env-local' }))
    expect(tab.results.replayOnly).toBe(true)
  })

  it('runs one exploration of a suite at a time, and stops it by its run id', async () => {
    let finish!: (value: ExplorationResult) => void
    const { runs, tab, calls } = setup({ answer: () => new Promise(resolve => { finish = resolve }) })
    const first = runs.run(tab)
    await vi.waitFor(() => expect(calls.length).toBe(1))
    expect(await runs.run(tab)).toBeNull()
    expect(await runs.runSaved(tab.collection, tab.suite, null)).toBeNull()

    await runs.stop(tab)
    expect(tab.results.stopping).toBe(true)
    const stop = calls.find(call => call.channel === IpcChannel.STOP_EXPLORATION)!
    expect(stop.args[0]).toBe(calls[0].args[2].runId)

    finish(result('stopped'))
    await first
    expect([tab.results.status, tab.results.stopping]).toEqual(['done', false])
  })

  it('explores a suite as saved for the assistant, with its budget, ignoring unsaved edits', async () => {
    const { runs, tab, collection, suite, calls } = setup()
    tab.draft.addRule('unsaved')
    await runs.runSaved(collection, suite, null, 40)
    const [collectionData, environment, options] = calls[0].args
    expect(collectionData.InvariantSuites[0].Rules).toEqual([])
    expect(environment).toBeNull()
    expect(options).toMatchObject({ suiteId: 'suite-1', budget: 40 })
    expect(tab.results.started).toBe(false)
  })

  it('shows a failure to reach the main process in the tab, and rethrows it', async () => {
    const { runs, tab } = setup({ answer: async () => { throw new Error('gone') } })
    await expect(runs.run(tab)).rejects.toThrow('gone')
    expect([tab.results.status, tab.results.error]).toEqual(['failed', 'gone'])
    expect(runs.isRunning(tab.suite)).toBe(false)
  })
})
