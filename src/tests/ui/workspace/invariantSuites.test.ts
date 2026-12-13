import { describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { ApiCollection } from '@shared/models/api/apiCollection'
import type { ExplorationFailure } from '@shared/types/explorationTypes'
import { InvariantSuiteActions, type SuiteTabsView } from '@/ui/workspace/invariantSuites'

function setup() {
  const collection = reactive(new ApiCollection('Bank', '', 'col-bank')) as ApiCollection
  const save = vi.fn(async () => {})
  const view: SuiteTabsView = { openSuite: vi.fn(), closeSuite: vi.fn(), adoptSuiteName: vi.fn() }
  const actions = new InvariantSuiteActions({ save, view: () => view, copyName: name => `${name} copy` })
  return { collection, save, view, actions, names: () => collection.InvariantSuites.map(suite => suite.Name) }
}

const failure: ExplorationFailure = {
  rule: 'money', message: 'expected 1 to be 2', report: [], originalActions: 5,
  confirmations: { broke: 3, of: 3 }, reproducible: true,
  steps: [{ Id: 1, Kind: 'action', RequestId: 'req-1', Name: 'open', Inputs: { amount: { Value: 5 } } }],
}

describe('InvariantSuiteActions', () => {
  it('creates, renames and refuses taken names ignoring case', async () => {
    const { collection, save, view, actions, names } = setup()
    const money = await actions.create(collection, ' Money ')
    expect(names()).toEqual(['Money'])
    expect(view.openSuite).toHaveBeenCalledWith(collection, money)
    expect(save).toHaveBeenCalledWith(collection)
    await expect(actions.create(collection, 'money')).rejects.toThrow('already exists')
    expect(actions.nameProblem(collection, ' ')).toBe('empty')
    expect(actions.nameProblem(collection, 'MONEY', money)).toBeNull()

    await actions.rename(collection, money, 'Ledger money')
    expect(names()).toEqual(['Ledger money'])
    expect(view.adoptSuiteName).toHaveBeenCalledWith(money)
  })

  it('duplicates right after the original, under a free name, and opens the copy', async () => {
    const { collection, actions, view, names } = setup()
    const money = await actions.create(collection, 'Money')
    await actions.create(collection, 'Other')
    await actions.saveFailure(collection, money, failure, 3)
    const copy = await actions.duplicate(collection, money)
    expect(names()).toEqual(['Money', 'Money copy', 'Other'])
    expect(copy.Id).not.toBe(money.Id)
    expect(copy.SavedFailures).toHaveLength(1)
    expect(copy.SavedFailures[0].Id).not.toBe(money.SavedFailures[0].Id)
    expect(view.openSuite).toHaveBeenLastCalledWith(collection, copy)
    expect((await actions.duplicate(collection, money)).Name).toBe('Money copy 2')
  })

  it('deletes a suite and closes its tab', async () => {
    const { collection, actions, view, names } = setup()
    const money = await actions.create(collection, 'Money')
    await actions.remove(collection, money)
    expect(names()).toEqual([])
    expect(view.closeSuite).toHaveBeenCalledWith(money)
  })

  it('keeps and forgets failures, and tells a kept one from a new one', async () => {
    const { collection, actions, save } = setup()
    const money = await actions.create(collection, 'Money')
    expect(InvariantSuiteActions.isSaved(money, failure)).toBe(false)
    const saved = await actions.saveFailure(collection, money, failure, 2 ** 32 + 5)
    expect(saved).toMatchObject({ Rule: 'money', Seed: 5, Steps: failure.steps })
    expect(Date.parse(saved.FoundAt)).not.toBeNaN()
    expect(InvariantSuiteActions.isSaved(money, failure)).toBe(true)
    expect(InvariantSuiteActions.isSaved(money, { ...failure, rule: 'other' })).toBe(false)

    save.mockClear()
    await actions.removeFailure(collection, money, 'not-there')
    expect(save).not.toHaveBeenCalled()
    await actions.removeFailure(collection, money, saved.Id)
    expect(money.SavedFailures).toEqual([])
  })
})
