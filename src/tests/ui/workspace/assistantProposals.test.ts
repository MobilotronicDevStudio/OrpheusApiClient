/**
 * The assistant's proposals: each shows a card, waits for the user unless
 * every change is allowed, applies, and undoes back to exactly what was there.
 */
import { describe, expect, it, vi } from 'vitest'
import { AssistantProposals, type ProposalView } from '@/ui/workspace/assistantProposals'
import { CollectionStore, type CollectionFiles } from '@/ui/workspace/collectionStore'
import { WorkspaceSession } from '@/ui/workspace/workspaceSession'
import { changeCards, type ChangeCard } from '@/ui/assistant/changes'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon'
import { IpcChannel } from '@shared/types/ipc'

const client = 'test-client'

function setup(unsaved = new Set<string>()) {
  const saves: string[] = []
  const files: CollectionFiles = {
    async invoke(channel: string, ...args: any[]) {
      if (channel === IpcChannel.SAVE_COLLECTION_TO_DISK) { saves.push(args[0]); return `managed/${args[0]}.json` }
      if (channel === IpcChannel.SAVE_JSON_FILE) { saves.push(args[0].Id); return { success: true, filePath: args[1] } }
      return true
    },
  }
  const store = new CollectionStore({ files, reportError: vi.fn() })
  const collection = new ApiCollection('Shop', '', 'col-shop')
  const orders = new ApiCollectionFolder('Orders')
  // As loaded from a collection file.
  const list = ApiRequest.fromObject({ Name: 'list', URL: '{{base}}/orders' })
  orders.Requests = [list]
  collection.Folders = [orders, new ApiCollectionFolder('Archive')]
  store.collections.value = [collection]
  store.dispose()
  const live = store.collections.value[0]
  const session = new WorkspaceSession({ files, store })
  const environment = new ApiEnvironment('env', 'Env')
  const view: ProposalView = {
    hasUnsavedChanges: request => unsaved.has(request.Name),
    reloadRequest: vi.fn(),
    closeRequest: vi.fn(),
  }
  const openAssistant = vi.fn()
  const persistEnvironment = vi.fn(async () => {})
  const proposals = new AssistantProposals({
    store, session, view: () => view, openAssistant,
    t: key => key,
    environments: () => [environment],
    persistEnvironment,
    collectionById: id => {
      const found = store.collections.value.find(c => c.Id === id)
      if (!found) throw new Error('not open')
      return found
    },
    containerAt: (c, path) => {
      const container = CollectionTreeCommon.containerAt(c, path)
      if (!container) throw new Error('assistant.unknownFolder')
      return container
    },
  })
  return { proposals, collection: live, list: live.Folders[0].Requests[0], view, openAssistant, saves, environment, persistEnvironment, session }
}

const lastCard = (): ChangeCard => changeCards[changeCards.length - 1]

async function answer(apply: boolean): Promise<void> {
  for (let i = 0; i < 20 && !lastCard()?.decide; i++) await Promise.resolve()
  lastCard().decide!(apply)
}

describe('AssistantProposals', () => {
  it('changes a request once the user accepts, and undoes it exactly', async () => {
    const { proposals, list, openAssistant, saves } = setup()
    const before = list.toJSONString()
    const outcome = proposals.proposeChange({ ref: {} as never, patch: { url: '{{base}}/orders/open', testScript: 'orpheus.test("ok", () => {})' }, autoApply: false, client }, list)
    await answer(true)
    expect(await outcome).toEqual({ applied: true, requestName: 'list' })
    expect(openAssistant).toHaveBeenCalled()
    expect(lastCard().sections.map(s => s.field)).toEqual(['request', 'testScript'])
    expect(list.URL).toBe('{{base}}/orders/open')
    expect(list.AssistantEdited).toBe(true)
    expect(saves).toEqual(['col-shop'])

    expect(await lastCard().undo!()).toBeNull()
    expect(lastCard().status).toBe('undone')
    // Back to what it was, but still flagged for review.
    expect(JSON.parse(list.toJSONString())).toEqual({ ...JSON.parse(before), AssistantEdited: true })
  })

  it('reports a discarded change and leaves the request alone', async () => {
    const { proposals, list } = setup()
    const outcome = proposals.proposeChange({ ref: {} as never, patch: { url: 'https://x.example.com' }, autoApply: false, client }, list)
    await answer(false)
    expect(await outcome).toMatchObject({ applied: false, reason: 'assistant.change.discardedByUser' })
    expect(list.URL).toBe('{{base}}/orders')
    expect(lastCard().status).toBe('discarded')
  })

  it('refuses a change to a request with unsaved edits, and an undo after the user edited it', async () => {
    const blocked = setup(new Set(['list']))
    await expect(blocked.proposals.proposeChange({ ref: {} as never, patch: { url: 'x' }, autoApply: true, client }, blocked.list)).rejects.toThrow('assistant.change.unsavedTab')

    const { proposals, list } = setup()
    await proposals.proposeChange({ ref: {} as never, patch: { url: '{{base}}/v2' }, autoApply: true, client }, list)
    list.URL = 'edited by the user'
    expect(await lastCard().undo!()).toBe('assistant.change.undoChanged')
  })

  it('applies at once when every change is allowed, and skips an empty change', async () => {
    const { proposals, list } = setup()
    const cards = changeCards.length
    expect(await proposals.proposeChange({ ref: {} as never, patch: { url: '{{base}}/orders' }, autoApply: true, client }, list)).toEqual({ applied: true, requestName: 'list' })
    expect(changeCards.length).toBe(cards)
    await proposals.proposeChange({ ref: {} as never, patch: { url: '{{base}}/all' }, autoApply: true, client }, list)
    expect(lastCard().status).toBe('applied')
  })

  it('creates a request and a folder, and undoes them', async () => {
    const { proposals, collection, view } = setup()
    const created = await proposals.proposeCreation({ kind: 'request', collectionId: 'col-shop', folderPath: ['Orders'], request: { name: 'new', method: 'GET', url: '{{base}}/new' }, autoApply: true, client }, collection)
    expect(created).toMatchObject({ applied: true, ref: { collectionId: 'col-shop', folderPath: ['Orders'], index: 1 } })
    expect(collection.Folders[0].Requests[1].AssistantEdited).toBe(true)
    expect(await lastCard().undo!()).toBeNull()
    expect(view.closeRequest).toHaveBeenCalled()
    expect(collection.Folders[0].Requests.map(r => r.Name)).toEqual(['list'])

    await proposals.proposeCreation({ kind: 'folder', collectionId: 'col-shop', folderPath: [], name: 'Reports', autoApply: true, client }, collection)
    expect(collection.Folders.map(f => f.Name)).toEqual(['Orders', 'Archive', 'Reports'])
    expect(await lastCard().undo!()).toBeNull()
    expect(collection.Folders.map(f => f.Name)).toEqual(['Orders', 'Archive'])
    await expect(proposals.proposeCreation({ kind: 'folder', collectionId: 'col-shop', folderPath: [], name: 'Orders', autoApply: true, client }, collection)).rejects.toThrow('assistant.change.folderExists')
  })

  it('moves a request and undoes the move to the same place', async () => {
    const { proposals, collection, list } = setup()
    const moved = await proposals.proposeMove({ ref: {} as never, toCollectionId: 'col-shop', toFolderPath: ['Archive'], autoApply: true, client }, list)
    expect(moved).toMatchObject({ applied: true, ref: { folderPath: ['Archive'], index: 0 } })
    expect(collection.Folders[1].Requests).toContain(list)
    expect(await lastCard().undo!()).toBeNull()
    expect(collection.Folders[0].Requests).toEqual([list])
    expect(collection.Folders[1].Requests).toEqual([])
    await expect(proposals.proposeMove({ ref: {} as never, toCollectionId: 'col-shop', toFolderPath: ['Orders'], autoApply: true, client }, list)).rejects.toThrow('assistant.change.alreadyThere')
  })

  it('always asks before deleting, and undoes the delete', async () => {
    const { proposals, collection, list } = setup()
    const outcome = proposals.proposeDelete({ ref: {} as never, client }, list)
    expect(lastCard().decide).toBeDefined()
    await answer(true)
    expect(await outcome).toEqual({ applied: true })
    expect(collection.Folders[0].Requests).toEqual([])
    expect(await lastCard().undo!()).toBeNull()
    expect(collection.Folders[0].Requests).toEqual([list])
  })

  it('changes variables, flags them, and undoes the values but not the flags', async () => {
    const { proposals, environment, persistEnvironment } = setup()
    environment.Variables.set('base', 'https://a.example.com')
    await proposals.proposeVariables({ scope: 'environment', environmentId: 'env', change: { set: { base: 'https://b.example.com', extra: '1' } }, autoApply: true, client })
    expect(environment.Variables.items).toEqual({ base: 'https://b.example.com', extra: '1' })
    expect(environment.AssistantEditedVariables).toEqual(['base', 'extra'])
    expect(proposals.unreviewedVariables()).toEqual([{ label: 'Env', names: ['base', 'extra'] }])

    expect(await lastCard().undo!()).toBeNull()
    expect(environment.Variables.items).toEqual({ base: 'https://a.example.com' })
    expect(environment.AssistantEditedVariables).toEqual(['base', 'extra'])

    await proposals.markVariablesReviewed()
    expect(proposals.unreviewedVariables()).toEqual([])
    expect(persistEnvironment).toHaveBeenCalledTimes(3)
  })

  it('changes globals and collection variables too', async () => {
    const { proposals, session, collection } = setup()
    await proposals.proposeVariables({ scope: 'globals', change: { set: { g: '1' } }, autoApply: true, client })
    await proposals.proposeVariables({ scope: 'collection', collectionId: 'col-shop', change: { set: { c: '2' } }, autoApply: true, client })
    expect(session.globals.value.Variables.get('g')).toBe('1')
    expect(collection.Variables.get('c')).toBe('2')
    expect(proposals.unreviewedVariables().map(v => v.label).sort()).toEqual(['Shop', 'assistant.change.globals'])
  })
})
