/**
 * Suites and plans the assistant proposes: a card with a diff, applied when
 * the user accepts, marked not reviewed, and undone back to what was there.
 */
import { describe, expect, it, vi } from 'vitest'
import { DefinitionProposals, type DefinitionView } from '@/ui/workspace/definitionProposals'
import { changeCards, type ChangeCard } from '@/ui/assistant/changes'
import { requestUid } from '@shared/assistant/requestIdentity'
import type { RequestRef } from '@shared/assistant/stateBridgeProtocol'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ExecutionPlan } from '@shared/models/api/executionPlan'
import { InvariantSuite } from '@shared/models/api/invariantSuite'

const client = 'test-client'

function setup(unsaved = new Set<string>()) {
  const collection = new ApiCollection('Ledger', '', 'col-ledger')
  const open = ApiRequest.fromObject({ Name: 'Open account', URL: '{{baseUrl}}/accounts' })
  const transfer = ApiRequest.fromObject({ Name: 'Transfer', URL: '{{baseUrl}}/transfers' })
  const folder = new ApiCollectionFolder('Reports')
  folder.Requests = [ApiRequest.fromObject({ Name: 'Totals', URL: '{{baseUrl}}/totals' })]
  collection.Requests = [open, transfer]
  collection.Folders = [folder]
  const other = new ApiCollection('Other', '', 'col-other')
  other.Requests = [ApiRequest.fromObject({ Name: 'Elsewhere', URL: 'https://other.example.com' })]

  const saves: string[] = []
  const view: DefinitionView = { hasUnsavedChanges: item => unsaved.has(item.Name), reload: vi.fn(), close: vi.fn() }
  const proposals = new DefinitionProposals({
    store: { save: async c => { saves.push(c.Name) } },
    view: () => view,
    openAssistant: vi.fn(),
    t: key => key,
    collections: () => [collection, other],
    environmentName: id => (id === 'env-1' ? 'Local' : id),
  })
  const ref = (request: ApiRequest, collectionId = collection.Id): RequestRef => ({ collectionId, folderPath: [], index: 0, uid: requestUid(request) })
  return { proposals, collection, other, open, transfer, folder, view, saves, ref }
}

const lastCard = (): ChangeCard => changeCards[changeCards.length - 1]

async function answer(apply: boolean): Promise<void> {
  for (let i = 0; i < 20 && !lastCard()?.decide; i++) await Promise.resolve()
  lastCard().decide!(apply)
}

describe('DefinitionProposals', () => {
  it('adds a suite once the user accepts, marked not reviewed, and undoes it', async () => {
    const { proposals, collection, open, transfer, view, saves, ref } = setup()
    const outcome = proposals.proposeSuite({
      collectionId: collection.Id,
      definition: {
        name: 'Money',
        actions: [{ ref: ref(open), weight: 1 }, { ref: ref(transfer), weight: 3 }],
        inputs: [{ Name: 'amount', Generator: { Kind: 'decimal', Min: 0.01, Max: 200, Places: 2 } }],
        rules: [{ name: 'total', reads: [ref(transfer)], code: 'orpheus.expect(1).toBe(1)' }],
        settings: { EnvironmentId: 'env-1', Seed: 4 },
      },
      autoApply: false,
      client,
    }, collection)
    await answer(true)
    const result = await outcome

    const suite = collection.InvariantSuites[0]
    expect(result).toEqual({ applied: true, id: suite.Id, problems: [] })
    expect(suite).toMatchObject({ Name: 'Money', AssistantEdited: true, Rules: [{ Name: 'total', Reads: [{ RequestId: transfer.Id }], Code: 'orpheus.expect(1).toBe(1)' }] })
    expect(suite.Actions.map(action => [action.RequestId, action.Name, action.Weight])).toEqual([[open.Id, 'Open account', 1], [transfer.Id, 'Transfer', 3]])
    expect(suite.Settings).toMatchObject({ EnvironmentId: 'env-1', Seed: 4 })
    const card = lastCard()
    expect(card).toMatchObject({ kind: 'create-suite', requestName: 'Money', collectionName: 'Ledger', status: 'applied' })
    expect(card.sections.map(section => section.field)).toEqual(['suite', 'rules'])
    expect(card.sections[0].lines.map(line => line.text)).toEqual(expect.arrayContaining([
      'Request: Transfer (weight 3)', 'Value amount: decimal 0.01 to 200, 2 places', 'Seed: 4', 'Environment: Local',
    ]))
    expect(view.reload).toHaveBeenCalledWith(suite)
    expect(saves).toEqual(['Ledger'])

    expect(await card.undo!()).toBeNull()
    expect(collection.InvariantSuites).toEqual([])
    expect(view.close).toHaveBeenCalledWith(suite)
  })

  it('changes only the fields given, keeps saved failures, and undoes to what was there', async () => {
    const { proposals, collection, open, ref } = setup()
    const suite = new InvariantSuite('Money')
    suite.Actions = [InvariantSuite.newAction(open.Id)]
    suite.Settings.Seed = 9
    suite.SavedFailures = [{ Id: 'f', Rule: 'total', Steps: [], Seed: 9, FoundAt: '' }]
    collection.InvariantSuites.push(suite)
    const live = collection.InvariantSuites[0]
    const before = JSON.stringify(live.toJSON())

    const result = await proposals.proposeSuite({
      collectionId: collection.Id, suiteId: live.Id,
      definition: { rules: [{ name: 'total', reads: [ref(open)], code: 'orpheus.expect(1).toBe(1)' }], settings: { Seed: null, InRangeOnly: true } },
      autoApply: true, client,
    }, collection)
    expect(result.applied).toBe(true)
    expect(live.Probes.map(probe => probe.RequestId)).toEqual([open.Id])
    expect(live.Actions).toHaveLength(1)
    expect(live.Settings.Seed).toBeUndefined()
    expect(live.Settings.InRangeOnly).toBe(true)
    expect(live.SavedFailures).toHaveLength(1)
    expect(lastCard().kind).toBe('change-suite')

    expect(await lastCard().undo!()).toBeNull()
    // Back to what it was, but still flagged: it may have run in between.
    expect(JSON.stringify({ ...live.toJSON(), AssistantEdited: undefined })).toBe(before)
    expect(live.AssistantEdited).toBe(true)
  })

  it('refuses requests of another collection, a taken name, and a tab with unsaved edits', async () => {
    const { proposals, collection, other, open, ref } = setup(new Set(['Edited']))
    await expect(proposals.proposeSuite({
      collectionId: collection.Id, definition: { name: 'X', actions: [{ ref: ref(other.Requests[0], other.Id), weight: 1 }] }, autoApply: true, client,
    }, collection)).rejects.toThrow('assistant.definition.unknownRequest')

    collection.InvariantSuites.push(new InvariantSuite('Money'), new InvariantSuite('Edited'))
    await expect(proposals.proposeSuite({ collectionId: collection.Id, definition: { name: 'money' }, autoApply: true, client }, collection))
      .rejects.toThrow('assistant.definition.nameTaken')
    await expect(proposals.proposeSuite({
      collectionId: collection.Id, suiteId: collection.InvariantSuites[1].Id, definition: { actions: [{ ref: ref(open), weight: 1 }] }, autoApply: true, client,
    }, collection)).rejects.toThrow('assistant.definition.unsavedTab')
    expect(collection.InvariantSuites.map(suite => suite.Actions.length)).toEqual([0, 0])
  })

  it('leaves the suite alone when the user discards it, and refuses undo after an edit', async () => {
    const { proposals, collection, open, ref } = setup()
    const discarded = proposals.proposeSuite({ collectionId: collection.Id, definition: { name: 'Money' }, autoApply: false, client }, collection)
    await answer(false)
    expect(await discarded).toEqual({ applied: false, reason: 'assistant.change.discardedByUser' })
    expect(collection.InvariantSuites).toEqual([])

    await proposals.proposeSuite({ collectionId: collection.Id, definition: { name: 'Money', actions: [{ ref: ref(open), weight: 1 }] }, autoApply: true, client }, collection)
    collection.InvariantSuites[0].Rules = [InvariantSuite.newRule('mine', '// mine now')]
    expect(await lastCard().undo!()).toBe('assistant.definition.undoChanged')
    expect(collection.InvariantSuites).toHaveLength(1)
  })

  it('builds a plan of requests and folders, with variables and data rows', async () => {
    const { proposals, collection, open, folder, ref } = setup()
    const result = await proposals.proposePlan({
      collectionId: collection.Id,
      definition: {
        name: 'Nightly',
        steps: [{ ref: ref(open), repeat: 2 }, { folderPath: ['Reports'], enabled: false }],
        settings: { Mode: 'parallel', Concurrency: 99 },
        variables: { set: { page: '1' } },
        dataRows: [{ user: 'ann' }],
      },
      autoApply: true,
      client,
    }, collection)
    const plan = collection.ExecutionPlans[0]
    expect(result).toEqual({ applied: true, id: plan.Id })
    expect(plan.Steps.map(step => [ExecutionPlan.targetOf(step), step.Name, step.Repeat, step.Enabled])).toEqual([
      [open.Id, 'Open account', 2, true],
      [folder.Id, 'Reports', 1, false],
    ])
    // Clamped by the model, as a plan loaded from a file would be.
    expect(plan.Settings).toMatchObject({ Mode: 'parallel', Concurrency: 20 })
    expect(plan).toMatchObject({ AssistantEdited: true, DataRows: [{ user: 'ann' }] })
    expect(plan.Variables.get('page')).toBe('1')
    expect(lastCard().sections[0].lines.map(line => line.text)).toEqual(expect.arrayContaining([
      'Step 1: Open account ×2', 'Step 2: folder Reports, disabled', 'Mode: parallel, 20 at a time', 'Variable page = 1', 'Data row 1: {"user":"ann"}',
    ]))

    await expect(proposals.proposePlan({ collectionId: collection.Id, definition: { name: 'B', steps: [{ folderPath: [] }] }, autoApply: true, client }, collection))
      .rejects.toThrow('assistant.definition.unknownFolder')
  })

  it('counts unreviewed suites and plans as the assistant\'s influence', () => {
    const { collection } = setup()
    expect(DefinitionProposals.hasUnreviewed([collection])).toBe(false)
    const plan = new ExecutionPlan('Smoke')
    plan.AssistantEdited = true
    collection.ExecutionPlans.push(plan)
    expect(DefinitionProposals.hasUnreviewed([collection])).toBe(true)
  })
})
