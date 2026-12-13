import { describe, expect, it } from 'vitest'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ExecutionPlan } from '@shared/models/api/executionPlan'

function smokePlan(): ExecutionPlan {
  const plan = new ExecutionPlan('Smoke', 'plan-1')
  plan.Description = 'Quick check'
  plan.Steps = [
    { ...ExecutionPlan.newStep('request', 'req-1', 'Login'), Id: 'step-1' },
    { ...ExecutionPlan.newStep('folder', 'fold-1', 'Orders'), Id: 'step-2', Repeat: 3, Enabled: false },
  ]
  plan.Settings = { Mode: 'parallel', Concurrency: 4, Iterations: 2, StopOnFirstFailure: true, DelayMs: 250 }
  plan.EnvironmentId = 'env-1'
  plan.Variables.set('user', 'ada')
  plan.DataRows = [{ id: 1 }, { id: 2 }]
  plan.DataFileName = 'ids.csv'
  plan.AssistantEdited = true
  return plan
}

describe('ExecutionPlan', () => {
  it('keeps every field through save and load', () => {
    const plan = smokePlan()
    const loaded = ExecutionPlan.fromObject(JSON.parse(JSON.stringify(plan.toJSON())))!
    expect(loaded.toJSON()).toEqual(plan.toJSON())
    expect(loaded.Variables.get('user')).toBe('ada')
  })

  it('leaves unset optional fields out', () => {
    expect(Object.keys(new ExecutionPlan('Empty', 'plan-1').toJSON())).toEqual(['Id', 'Name', 'Steps', 'Settings'])
  })

  it('clamps settings and repeats, and drops steps it cannot read', () => {
    const plan = ExecutionPlan.fromObject({
      Name: 'Odd',
      Settings: { Mode: 'sideways', Concurrency: 99, Iterations: 0, DelayMs: -5, StopOnFirstFailure: 'yes' },
      Steps: [
        { Kind: 'request', RequestId: 'req-1', Repeat: 2.6 },
        { Kind: 'request' },
        { Kind: 'script', ScriptId: 'x' },
        null,
        { Kind: 'folder', FolderId: 'fold-1', Repeat: -1, Enabled: false },
      ],
      DataRows: [{ a: 1 }, 'row', [1], null],
    })!
    expect(plan.Settings).toEqual({ Mode: 'serial', Concurrency: 20, Iterations: 1, StopOnFirstFailure: false, DelayMs: 0 })
    expect(plan.Steps.map(step => [step.Kind, ExecutionPlan.targetOf(step), step.Repeat, step.Enabled])).toEqual([
      ['request', 'req-1', 3, true],
      ['folder', 'fold-1', 1, false],
    ])
    expect(plan.Steps.every(step => step.Id)).toBe(true)
    expect(plan.DataRows).toEqual([{ a: 1 }])
  })

  it('reads nothing that is not a plan', () => {
    expect([null, 'plan', [], 3].map(value => ExecutionPlan.fromObject(value))).toEqual([null, null, null, null])
  })

  it('copies a plan with new plan and step ids', () => {
    const plan = smokePlan()
    const copy = ExecutionPlan.copyOf(plan, 'Smoke copy')
    expect(copy.Id).not.toBe(plan.Id)
    expect(copy.Name).toBe('Smoke copy')
    expect(copy.Steps.map(step => step.Id)).not.toContain('step-1')
    expect(copy.Steps.map(ExecutionPlan.targetOf)).toEqual(['req-1', 'fold-1'])
    copy.Variables.set('user', 'grace')
    expect(plan.Variables.get('user')).toBe('ada')
  })
})

describe('ApiCollection with execution plans', () => {
  it('saves plans only when it has some', () => {
    const collection = new ApiCollection('Shop', '', 'col-shop')
    expect('ExecutionPlans' in collection.toJSON()).toBe(false)
    collection.ExecutionPlans = [smokePlan()]
    const loaded = ApiCollection.fromJSON(collection.toJSONString())
    expect(loaded.ExecutionPlans.map(plan => plan.toJSON())).toEqual([smokePlan().toJSON()])
  })

  it('keeps request and folder ids through save and load', () => {
    const collection = new ApiCollection('Shop', '', 'col-shop')
    const folder = new ApiCollectionFolder('Orders')
    const request = new ApiRequest()
    folder.Requests = [request]
    collection.Folders = [folder]
    const loaded = ApiCollection.fromJSON(collection.toJSONString())
    expect(loaded.Folders[0].Id).toBe(folder.Id)
    expect(loaded.Folders[0].Requests[0].Id).toBe(request.Id)
  })

  it('gives a new id to a request, folder or plan that repeats an earlier one', () => {
    const json = JSON.stringify({
      Name: 'Shop',
      Requests: [{ Id: 'same', Name: 'a' }, { Id: 'same', Name: 'b' }],
      Folders: [{ Id: 'same', Name: 'f', Requests: [{ Id: 'other', Name: 'c' }] }],
      ExecutionPlans: [{ Id: 'other', Name: 'p' }],
    })
    const loaded = ApiCollection.fromJSON(json)
    const ids = [loaded.Requests[0].Id, loaded.Requests[1].Id, loaded.Folders[0].Id, loaded.Folders[0].Requests[0].Id, loaded.ExecutionPlans[0].Id]
    expect(ids[0]).toBe('same')
    expect(ids[3]).toBe('other')
    expect(new Set(ids).size).toBe(5)
  })
})
