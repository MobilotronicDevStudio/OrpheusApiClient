import { describe, expect, it } from 'vitest'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ExecutionPlan } from '@shared/models/api/executionPlan'
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon'
import { PlanDraft, LARGE_DATA_ROWS } from '@/ui/workspace/planDraft'
import { setScript } from '../../scriptHelpers'

/** Shop: login, Orders/[list] */
function shop() {
  const login = ApiRequest.fromObject({ Name: 'login' })
  const list = ApiRequest.fromObject({ Name: 'list' })
  const orders = new ApiCollectionFolder('Orders')
  orders.Requests = [list]
  const collection = new ApiCollection('Shop', '', 'col-shop')
  collection.Requests = [login]
  collection.Folders = [orders]
  const plan = new ExecutionPlan('Smoke', 'plan-1')
  plan.Variables.set('user', 'ada')
  collection.ExecutionPlans = [plan]
  return { collection, plan, login, list, orders, draft: new PlanDraft({ collection, plan }) }
}

describe('PlanDraft', () => {
  it('adds steps, each named after what it points at', () => {
    const { draft, login, orders, list } = shop()
    draft.addTargets([{ kind: 'request', id: list.Id }, { kind: 'folder', id: orders.Id }, { kind: 'request', id: login.Id }])
    expect(draft.stepViews.map(view => [view.step.Kind, view.name, view.location, view.broken])).toEqual([
      ['request', 'list', 'Orders', false],
      ['folder', 'Orders', '', false],
      ['request', 'login', '', false],
    ])
    expect(draft.isDirty).toBe(true)
  })

  it('moves, toggles, repeats and removes steps', () => {
    const { draft, login, orders, list } = shop()
    draft.addTargets([{ kind: 'request', id: login.Id }, { kind: 'folder', id: orders.Id }, { kind: 'request', id: list.Id }])
    draft.moveStep(2, 0)
    draft.moveStep(0, 99)
    expect(draft.stepViews.map(view => view.name)).toEqual(['login', 'Orders', 'list'])
    draft.setEnabled(1, false)
    draft.setRepeat(0, 2.4)
    draft.setRepeat(2, 0)
    expect(draft.form.steps.map(step => [step.Enabled, step.Repeat])).toEqual([[true, 2], [false, 1], [true, 1]])
    draft.removeStep(1)
    expect(draft.stepViews.map(view => view.name)).toEqual(['login', 'list'])
  })

  it('marks a step broken once its target is gone, keeping the name it had', () => {
    const { draft, collection, list } = shop()
    draft.addTargets([{ kind: 'request', id: list.Id }])
    draft.save()
    CollectionTreeCommon.removeRequest(collection, list)
    expect(draft.stepViews).toMatchObject([{ name: 'list', broken: true }])
  })

  it('writes the edits onto the plan only on save', () => {
    const { draft, plan, login } = shop()
    draft.addTargets([{ kind: 'request', id: login.Id }])
    draft.form.name = '  Smoke test '
    draft.form.settings.Mode = 'parallel'
    draft.form.environmentId = 'env-1'
    draft.form.variables = [{ key: 'user', value: 'grace' }, { key: ' ', value: 'dropped' }, { key: 'page', value: '2' }]
    expect(plan.Steps).toEqual([])

    const toRun = draft.toPlan()
    expect([toRun.Id, toRun.Name, toRun.Steps.length, toRun.Variables.items]).toEqual(['plan-1', 'Smoke test', 1, { user: 'grace', page: '2' }])
    expect(plan.Name).toBe('Smoke')

    draft.save()
    expect(draft.isDirty).toBe(false)
    expect([plan.Name, plan.Settings.Mode, plan.EnvironmentId, plan.Steps[0].Name]).toEqual(['Smoke test', 'parallel', 'env-1', 'login'])
    expect(plan.Variables.items).toEqual({ user: 'grace', page: '2' })
  })

  it('imports data rows from a file, and clears them', () => {
    const { draft } = shop()
    expect(draft.importData('id\n1\n2\n', '.csv', 'ids.csv')).toBe(2)
    expect([draft.form.dataRows, draft.form.dataFileName]).toEqual([[{ id: 1 }, { id: 2 }], 'ids.csv'])
    draft.clearData()
    expect([draft.form.dataRows, draft.form.dataFileName]).toEqual([[], null])
    expect(() => draft.importData('{', '.json', 'bad.json')).toThrow()
  })

  it('warns about data large enough to bloat the collection file', () => {
    const { draft } = shop()
    draft.form.dataRows = Array.from({ length: LARGE_DATA_ROWS + 1 }, (_, i) => ({ i }))
    expect(draft.hasLargeData).toBe(true)
    draft.form.dataRows = [{ blob: 'x'.repeat(1024 * 1024) }]
    expect(draft.hasLargeData).toBe(true)
    draft.form.dataRows = [{ i: 1 }]
    expect(draft.hasLargeData).toBe(false)
  })

  it('rereads the plan after a change elsewhere, unless it has edits', () => {
    const { draft, plan } = shop()
    plan.Name = 'Renamed'
    draft.reload()
    expect(draft.form.name).toBe('Renamed')
    draft.form.description = 'mine'
    plan.Name = 'Again'
    draft.reload()
    expect(draft.form.name).toBe('Renamed')
  })

  it('takes a rename made elsewhere without losing edits or counting it as one', () => {
    const { draft, plan } = shop()
    draft.adoptName()
    expect(draft.isDirty).toBe(false)
    plan.Name = 'Renamed'
    draft.adoptName()
    expect([draft.form.name, draft.isDirty]).toEqual(['Renamed', false])
    draft.form.description = 'mine'
    plan.Name = 'Again'
    draft.adoptName()
    expect([draft.form.name, draft.form.description, draft.isDirty]).toEqual(['Again', 'mine', true])
    draft.form.description = ''
    expect(draft.isDirty).toBe(false)
  })
  it('flags variables a step uses before any step sets them, or that nothing defines', () => {
    const { draft, collection, login, list, orders } = shop()
    setScript(login, { postRequestScript: "orpheus.environment.set('token', 'x')" })
    list.URL = '{{baseUrl}}/orders?token={{token}}&page={{page}}&user={{user}}&sku={{sku}}'
    const audit = ApiRequest.fromObject({ Name: 'audit', URL: '{{baseUrl}}/audit/{{orderId}}' })
    const open = ApiRequest.fromObject({ Name: 'open', URL: '{{baseUrl}}/orders' })
    setScript(open, { postRequestScript: "orpheus.collectionVariables.set('orderId', 1)" })
    collection.Requests.push(audit, open)
    draft.form.dataRows = [{ sku: 'A1' }]

    draft.addTargets([{ kind: 'folder', id: orders.Id }, { kind: 'request', id: login.Id }, { kind: 'request', id: audit.Id }, { kind: 'request', id: open.Id }])
    expect(draft.flowWarnings(['baseUrl'])).toEqual([
      { late: ['token'], missing: ['page'] },
      { late: [], missing: [] },
      { late: ['orderId'], missing: [] },
      { late: [], missing: [] },
    ])

    draft.moveStep(1, 0)
    draft.setEnabled(3, false)
    expect(draft.flowWarnings(['baseUrl', 'page'])).toEqual([
      { late: [], missing: [] },
      { late: [], missing: [] },
      { late: [], missing: ['orderId'] },
      { late: [], missing: [] },
    ])
  })
})
