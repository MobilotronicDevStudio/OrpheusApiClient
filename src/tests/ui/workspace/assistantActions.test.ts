/**
 * What the assistant may run, and what the user is shown before it runs:
 * the approval rows, the folder and environment checks, and the exploration
 * budget limit. Runs and sends are faked.
 */
import { describe, expect, it, vi } from 'vitest'
import { AssistantActions } from '@/ui/workspace/assistantActions'
import { WorkspaceTree } from '@/ui/workspace/workspaceTree'
import type { ApprovalSummary } from '@/ui/assistant/approval'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { ApiGlobals } from '@shared/models/api/apiGlobals'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { InvariantSuite } from '@shared/models/api/invariantSuite'
import { ASSISTANT_EXPLORATION_LIMIT } from '@shared/assistant/stateBridgeProtocol'
import { requestUid } from '@shared/assistant/requestIdentity'

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key)

function request(name: string, url: string): ApiRequest {
  const r = new ApiRequest()
  r.Name = name
  r.URL = url
  return r
}

function setup() {
  const collection = new ApiCollection('Shop', '', 'col-shop')
  collection.Variables.set('host', 'https://api.example.com')
  const folder = new ApiCollectionFolder('Orders')
  folder.Requests = [request('list', '{{host}}/orders'), request('away', 'https://elsewhere.example.com/x')]
  collection.Requests = [request('top', '{{host}}/top')]
  collection.Folders = [folder]
  const suite = new InvariantSuite('Money', 'suite-1')
  collection.InvariantSuites.push(suite)

  const staging = new ApiEnvironment('env-staging', 'Staging')
  const shown: ApprovalSummary[] = []
  const runs = { run: vi.fn(async () => ({}) as any), lastRun: vi.fn(() => null) }
  const suiteRuns = { runSaved: vi.fn(async () => ({}) as any) }
  const actions = new AssistantActions({
    collections: () => [collection],
    ownerOf: () => collection,
    environments: () => [staging],
    environmentFor: () => null,
    tree: new WorkspaceTree({ globals: () => new ApiGlobals(), t }),
    sender: { lastResponse: () => null, sendForAssistant: vi.fn(async () => ({}) as any) },
    runs,
    planRuns: { environmentOf: () => ({ environment: null, missing: false }), requestOf: vi.fn() as any },
    suiteRuns,
    proposals: {} as any,
    definitions: {} as any,
    approve: async summary => { shown.push(summary); return true },
    t,
  })
  return { actions, collection, folder, suite, shown, runs, suiteRuns }
}

describe('AssistantActions', () => {
  it('shows where a request really goes, once its variables resolve', async () => {
    const { actions, collection, shown } = setup()
    const top = collection.Requests[0]
    await actions.requestApproval({
      tool: 'run_request',
      args: { ref: { collectionId: 'col-shop', folderPath: [], index: 0, uid: requestUid(top) } },
    })
    expect(shown[0].rows).toContainEqual(['assistant.destination', 'https://api.example.com'])
    expect(shown[0].rows).toContainEqual(['assistant.environment', 'assistant.noEnvironment'])
  })

  it('lists a folder run\'s requests and each destination once', async () => {
    const { actions, shown } = setup()
    await actions.requestApproval({ tool: 'run_collection', args: { collectionId: 'col-shop', folderPath: ['Orders'], environmentId: 'env-staging' } })
    expect(shown[0].rows).toEqual([
      ['assistant.collection', 'Shop'],
      ['assistant.folder', 'Orders'],
      ['assistant.requests', '2'],
      ['assistant.destination', 'https://api.example.com, https://elsewhere.example.com'],
      ['assistant.environment', 'Staging'],
    ])
  })

  it('refuses an unknown environment or folder before asking', async () => {
    const { actions, collection, shown, runs } = setup()
    await expect(actions.requestApproval({ tool: 'run_collection', args: { collectionId: 'col-shop', environmentId: 'env-gone' } }))
      .rejects.toThrow('assistant.unknownEnvironment')
    await expect(actions.runCollection({ collectionId: 'col-shop', folderPath: ['Nowhere'] }, collection))
      .rejects.toThrow('assistant.unknownFolder')
    expect(shown).toEqual([])
    expect(runs.run).not.toHaveBeenCalled()
  })

  it('keeps an exploration within the budget a tool may start', async () => {
    const { actions, collection, suite, suiteRuns } = setup()
    const over = { collectionId: 'col-shop', suiteId: 'suite-1', budget: ASSISTANT_EXPLORATION_LIMIT + 1 }
    await expect(actions.requestApproval({ tool: 'run_suite', args: over })).rejects.toThrow(/more than the/)
    await expect(actions.runSuite(over, collection, suite)).rejects.toThrow(/more than the/)
    await actions.runSuite({ collectionId: 'col-shop', suiteId: 'suite-1', budget: 50 }, collection, suite)
    expect(suiteRuns.runSaved).toHaveBeenCalledWith(collection, suite, null, 50)
  })
})
