import { describe, expect, it } from 'vitest'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ExecutionPlan } from '@shared/models/api/executionPlan'
import { ExecutionPlanCommon } from '@shared/models/api/executionPlanCommon'

function request(name: string): ApiRequest {
  const r = new ApiRequest()
  r.Name = name
  return r
}

/**
 * Shop
 *   login
 *   Orders/
 *     list
 *     Archive/
 *       old
 */
function shop() {
  const login = request('login')
  const list = request('list')
  const old = request('old')
  const archive = new ApiCollectionFolder('Archive')
  archive.Requests = [old]
  const orders = new ApiCollectionFolder('Orders')
  orders.Requests = [list]
  orders.Folders = [archive]
  const collection = new ApiCollection('Shop', '', 'col-shop')
  collection.Requests = [login]
  collection.Folders = [orders]
  return { collection, login, list, old, orders, archive }
}

function planOf(...steps: ReturnType<typeof ExecutionPlan.newStep>[]): ExecutionPlan {
  const plan = new ExecutionPlan('Plan')
  plan.Steps = steps
  return plan
}

describe('ExecutionPlanCommon.resolve', () => {
  it('resolves request and folder steps with their folder ancestry', () => {
    const { collection, login, list, old, orders, archive } = shop()
    const plan = planOf(ExecutionPlan.newStep('folder', orders.Id), ExecutionPlan.newStep('request', login.Id))
    const [folderStep, requestStep] = ExecutionPlanCommon.resolve(collection, plan.Steps)

    expect(folderStep.state).toBe('ready')
    if (folderStep.state !== 'ready') return
    expect(folderStep.name).toBe('Orders')
    expect(folderStep.items.map(item => [item.request, item.folders])).toEqual([[list, [orders]], [old, [orders, archive]]])

    expect(requestStep).toMatchObject({ state: 'ready', name: 'login', stepIndex: 1, items: [{ request: login, folders: [] }] })
  })

  it('marks steps whose target is gone, and disabled steps', () => {
    const { collection, list } = shop()
    const disabled = { ...ExecutionPlan.newStep('request', list.Id), Enabled: false }
    const plan = planOf(ExecutionPlan.newStep('request', 'gone'), ExecutionPlan.newStep('folder', 'gone'), disabled)
    expect(ExecutionPlanCommon.resolve(collection, plan.Steps).map(step => step.state === 'missing' ? step.reason : step.state))
      .toEqual(['requestMissing', 'folderMissing', 'disabled'])
    expect(ExecutionPlanCommon.brokenSteps(collection, plan)).toBe(2)
  })

  it('counts one pass: each ready step times its repeat, a missing step once', () => {
    const { collection, login, orders, list } = shop()
    const plan = planOf(
      { ...ExecutionPlan.newStep('folder', orders.Id), Repeat: 2 },
      ExecutionPlan.newStep('request', login.Id),
      ExecutionPlan.newStep('request', 'gone'),
      { ...ExecutionPlan.newStep('request', list.Id), Enabled: false },
    )
    expect(ExecutionPlanCommon.passLength(collection, plan.Steps)).toBe(2 * 2 + 1 + 1)
  })

  it('lists each request a plan sends once', () => {
    const { collection, login, list, old, orders } = shop()
    const plan = planOf(ExecutionPlan.newStep('request', login.Id), ExecutionPlan.newStep('folder', orders.Id), ExecutionPlan.newStep('request', login.Id))
    expect(ExecutionPlanCommon.requestsOf(collection, plan.Steps)).toEqual([login, list, old])
  })
})

describe('ExecutionPlanCommon names', () => {
  function withPlans(...names: string[]) {
    const { collection } = shop()
    collection.ExecutionPlans = names.map((name, i) => new ExecutionPlan(name, `plan-${i}`))
    return collection
  }

  it('finds a plan by id, then exact name, then name ignoring case', () => {
    const collection = withPlans('Smoke', 'smoke', 'Regression', 'plan-0')
    expect(ExecutionPlanCommon.matching(collection, 'plan-2').map(p => p.Name)).toEqual(['Regression'])
    expect(ExecutionPlanCommon.matching(collection, 'smoke').map(p => p.Id)).toEqual(['plan-1'])
    expect(ExecutionPlanCommon.matching(collection, 'SMOKE').map(p => p.Id)).toEqual(['plan-0', 'plan-1'])
    expect(ExecutionPlanCommon.matching(collection, 'regression ').map(p => p.Id)).toEqual(['plan-2'])
    expect(ExecutionPlanCommon.matching(collection, 'nothing')).toEqual([])
  })

  it('treats names that differ only in case as taken, except the plan itself', () => {
    const collection = withPlans('Smoke')
    expect(ExecutionPlanCommon.isNameTaken(collection, 'SMOKE')).toBe(true)
    expect(ExecutionPlanCommon.isNameTaken(collection, 'smoke', 'plan-0')).toBe(false)
  })

  it('numbers a name until it is free', () => {
    expect(ExecutionPlanCommon.uniqueName(withPlans('Smoke', 'smoke 2'), 'Smoke')).toBe('Smoke 3')
    expect(ExecutionPlanCommon.uniqueName(withPlans(), 'Smoke')).toBe('Smoke')
  })
})
