import { describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ExecutionPlan } from '@shared/models/api/executionPlan'
import { ExecutionPlanActions, type PlanTabsView } from '@/ui/workspace/executionPlans'
import { PlanStepPicker } from '@/ui/workspace/planStepPicker'

function setup() {
  const collection = reactive(new ApiCollection('Shop', '', 'col-shop')) as ApiCollection
  const save = vi.fn(async () => {})
  const view: PlanTabsView = { openPlan: vi.fn(), closePlan: vi.fn(), adoptPlanName: vi.fn() }
  const actions = new ExecutionPlanActions({ save, view: () => view, copyName: name => `${name} copy` })
  return { collection, save, view, actions, names: () => collection.ExecutionPlans.map(plan => plan.Name) }
}

describe('ExecutionPlanActions', () => {
  it('creates a plan under a unique name, opens it and saves', async () => {
    const { collection, save, view, actions, names } = setup()
    const plan = await actions.create(collection, '  Smoke ')
    expect(names()).toEqual(['Smoke'])
    expect(plan).toBe(collection.ExecutionPlans[0])
    expect(view.openPlan).toHaveBeenCalledWith(collection, plan)
    expect(save).toHaveBeenCalledWith(collection)

    expect(actions.nameProblem(collection, 'SMOKE')).toBe('taken')
    expect(actions.nameProblem(collection, ' ')).toBe('empty')
    await expect(actions.create(collection, 'smoke')).rejects.toThrow('already exists')
    expect(names()).toEqual(['Smoke'])
  })

  it('renames a plan, keeping its own name allowed, and tells its tab', async () => {
    const { collection, view, actions, names } = setup()
    const smoke = await actions.create(collection, 'Smoke')
    await actions.create(collection, 'Nightly')
    expect(actions.nameProblem(collection, 'smoke', smoke)).toBeNull()
    await actions.rename(collection, smoke, 'Smoke test')
    expect(names()).toEqual(['Smoke test', 'Nightly'])
    expect(view.adoptPlanName).toHaveBeenCalledWith(smoke)
    await expect(actions.rename(collection, smoke, 'nightly')).rejects.toThrow()
  })

  it('duplicates a plan right after it under a free name', async () => {
    const { collection, view, actions, names } = setup()
    const smoke = await actions.create(collection, 'Smoke')
    await actions.create(collection, 'Nightly')
    smoke.Variables.set('user', 'ada')
    const copy = await actions.duplicate(collection, smoke)
    const again = await actions.duplicate(collection, smoke)
    expect(names()).toEqual(['Smoke', 'Smoke copy 2', 'Smoke copy', 'Nightly'])
    expect([copy.Id === smoke.Id, copy.Variables.get('user')]).toEqual([false, 'ada'])
    expect(view.openPlan).toHaveBeenLastCalledWith(collection, again)
  })

  it('deletes a plan and closes its tab', async () => {
    const { collection, view, save, actions, names } = setup()
    const smoke = await actions.create(collection, 'Smoke')
    save.mockClear()
    await actions.remove(collection, smoke)
    expect(names()).toEqual([])
    expect(view.closePlan).toHaveBeenCalledWith(smoke)
    expect(save).toHaveBeenCalledTimes(1)
    await actions.remove(collection, smoke)
    expect(save).toHaveBeenCalledTimes(1)
  })
})

describe('PlanStepPicker', () => {
  it('offers the tree by id and gives the checked items back in tree order', () => {
    const collection = new ApiCollection('Shop', '', 'col-shop')
    const login = ApiRequest.fromObject({ Name: 'login' })
    const list = ApiRequest.fromObject({ Name: 'list' })
    const orders = new ApiCollectionFolder('Orders')
    const empty = new ApiCollectionFolder('Empty')
    orders.Requests = [list]
    collection.Requests = [login]
    collection.Folders = [orders, empty]

    const nodes = PlanStepPicker.nodes(collection)
    expect(nodes.map(node => [node.label, node.kind, node.children?.map(child => child.label)])).toEqual([
      ['login', 'request', undefined],
      ['Orders', 'folder', ['list']],
      ['Empty', 'folder', undefined],
    ])
    const keys = [
      PlanStepPicker.keyOf({ kind: 'folder', id: empty.Id }),
      PlanStepPicker.keyOf({ kind: 'request', id: list.Id }),
      PlanStepPicker.keyOf({ kind: 'request', id: login.Id }),
      'request:gone',
    ]
    expect(PlanStepPicker.targetsOf(collection, keys)).toEqual([
      { kind: 'request', id: login.Id },
      { kind: 'request', id: list.Id },
      { kind: 'folder', id: empty.Id },
    ])
    expect(new ExecutionPlan('x').Steps).toEqual([])
  })
})
