import { describe, expect, it, vi } from 'vitest'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ExecutionPlan } from '@shared/models/api/executionPlan'
import { IpcChannel } from '@shared/types/ipc'
import type { CollectionRunProgress, CollectionRunResult } from '@shared/types/collectionRunTypes'
import type { CollectionRunRequest } from '@/ui/workspace/collectionRuns'
import { RequestFormMapper } from '@/ui/workspace/requestForm'
import { WorkspaceTabs } from '@/ui/workspace/workspaceTabs'
import { PlanRuns } from '@/ui/workspace/planRuns'

const mapper = new RequestFormMapper({ defaultBodyName: () => 'Default', newVersionName: () => 'Version' })

function setup(run?: (request: CollectionRunRequest) => Promise<CollectionRunResult>) {
  const login = ApiRequest.fromObject({ Name: 'login' })
  const collection = new ApiCollection('Shop', '', 'col-shop')
  collection.Requests = [login]
  const plan = new ExecutionPlan('Smoke', 'plan-1')
  plan.Steps = [ExecutionPlan.newStep('request', login.Id)]
  collection.ExecutionPlans = [plan]

  const shared = new ApiEnvironment('env-shared', 'Shared')
  const staging = new ApiEnvironment('env-staging', 'Staging')
  let progress: ((event: unknown, progress: CollectionRunProgress) => void) | null = null
  const listen = vi.fn((channel: string, handler: (event: unknown, progress: CollectionRunProgress) => void) => {
    expect(channel).toBe(IpcChannel.COLLECTION_RUN_PROGRESS)
    progress = handler
    return () => { progress = null }
  })
  const requests: CollectionRunRequest[] = []
  const runs = new PlanRuns({
    runs: {
      expectedCount: () => 1,
      run: async (_collection, request) => {
        requests.push(request)
        progress?.(null, { runId: request.runId, completedIndex: 0, requestName: 'login', progress: { completed: 1, total: 1, passed: 1, failed: 0, skipped: 0 } } as CollectionRunProgress)
        progress?.(null, { runId: 'someone-else', completedIndex: 0, requestName: 'other', progress: { completed: 1, total: 9, passed: 1, failed: 0, skipped: 0 } } as CollectionRunProgress)
        return run ? run(request) : { results: [], passed: 1, failed: 0, skipped: 0, totalRequests: 1, totalDurationMs: 5 } as unknown as CollectionRunResult
      },
    },
    listen,
    environments: () => [shared, staging],
    environmentFor: () => shared,
  })
  const tabs = new WorkspaceTabs({ mapper, onClosed: () => {} })
  const tab = tabs.openPlan(collection, plan)
  return { runs, tab, plan, requests, staging, shared, isListening: () => progress !== null }
}

describe('PlanRuns', () => {
  it('runs the plan as edited, with its settings, streaming only its own progress into the tab', async () => {
    const { runs, tab, plan, requests, staging, isListening } = setup()
    tab.draft.form.settings = { ...tab.draft.form.settings, Mode: 'parallel', Concurrency: 4, DelayMs: 20, Iterations: 2 }
    tab.draft.form.environmentId = staging.Id
    tab.draft.form.variables = [{ key: 'user', value: 'ada' }]

    let streamed = 0
    const add = tab.results.add.bind(tab.results)
    tab.results.add = progress => { streamed++; add(progress) }
    const result = await runs.run(tab)

    expect(result?.passed).toBe(1)
    expect(streamed).toBe(1)
    expect(requests[0]).toMatchObject({
      mode: 'parallel', concurrency: 4, delayMs: 20, iterations: 2, environment: staging,
      plan: { id: 'plan-1', variables: { user: 'ada' } },
    })
    expect(requests[0].runId).toBeTruthy()
    expect(plan.Settings.Mode).toBe('serial')
    expect([tab.results.finished?.passed, runs.isRunning(plan), isListening()]).toEqual([1, false, false])
  })

  it('falls back to the collection\'s environment when the bound one is gone', () => {
    const { runs, tab, shared } = setup()
    expect(runs.environmentOf(tab.collection, null)).toEqual({ environment: shared, missing: false })
    expect(runs.environmentOf(tab.collection, 'env-gone')).toEqual({ environment: shared, missing: true })
  })

  it('runs a plan once at a time, and stops the results when the run fails', async () => {
    let finish!: () => void
    const { runs, tab, plan } = setup(() => new Promise((_, reject) => { finish = () => reject(new Error('boom')) }))
    const first = runs.run(tab)
    await Promise.resolve()
    expect(runs.isRunning(plan)).toBe(true)
    expect(await runs.run(tab)).toBeNull()
    finish()
    await expect(first).rejects.toThrow('boom')
    expect([runs.isRunning(plan), tab.results.running]).toEqual([false, false])
  })
})
