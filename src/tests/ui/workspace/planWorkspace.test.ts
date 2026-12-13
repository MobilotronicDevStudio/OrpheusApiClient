/**
 * The plans in the sidebar: naming one in the dialog, opening and running it
 * through its tab. The plan actions are real; tabs and runs are faked.
 */
import { describe, expect, it, vi } from 'vitest'
import { PlanWorkspace } from '@/ui/workspace/planWorkspace'
import { ExecutionPlanActions } from '@/ui/workspace/executionPlans'
import { ApiCollection } from '@shared/models/api/apiCollection'
import type { ExecutionPlan } from '@shared/models/api/executionPlan'
import type { PlanTab } from '@/ui/workspace/workspaceTabs'

function setup(collection: ApiCollection | null = new ApiCollection('Shop', '', 'col-shop')) {
  const save = vi.fn(async () => {})
  const messages = { success: vi.fn(), warning: vi.fn(), error: vi.fn() }
  const persistSession = vi.fn()
  const tab = (c: ApiCollection, plan: ExecutionPlan) => ({ collection: c, plan, draft: { form: { environmentId: null }, save: vi.fn() } }) as unknown as PlanTab
  const runs = { environmentOf: vi.fn(() => ({ environment: null, missing: false })), run: vi.fn(async () => null) }
  const plans = new PlanWorkspace({
    actions: new ExecutionPlanActions({ save, view: () => null, copyName: name => `${name} copy` }),
    runs,
    collection: () => collection,
    openTab: tab,
    persistSession,
    save,
    messages,
    t: key => (key === 'plans.defaultName' ? 'New plan' : key),
  })
  return { plans, collection: collection!, messages, persistSession, runs }
}

describe('PlanWorkspace', () => {
  it('names a new plan with a name not yet taken, and creates it', async () => {
    const { plans, collection, persistSession } = setup()
    plans.openNaming('create')
    expect(plans.naming).toMatchObject({ show: true, mode: 'create', initialName: 'New plan', collection })
    await plans.named('Smoke')
    expect(collection.ExecutionPlans.map(plan => plan.Name)).toEqual(['Smoke'])
    expect(persistSession).toHaveBeenCalled()

    plans.openNaming('create')
    expect(plans.nameProblem('Smoke')).toBe('taken')
  })

  it('renames the plan the dialog was opened for, and shows why a name is refused', async () => {
    const { plans, collection, messages } = setup()
    await plans.named('ignored: the dialog was never opened')
    expect(collection.ExecutionPlans).toEqual([])

    plans.openNaming('create')
    await plans.named('Smoke')
    plans.openNaming('rename', collection.ExecutionPlans[0])
    expect(plans.naming.initialName).toBe('Smoke')
    await plans.named('Regression')
    expect(collection.ExecutionPlans[0].Name).toBe('Regression')

    await plans.named('')
    expect(messages.error).toHaveBeenCalled()
  })

  it('runs from the sidebar through the plan\'s tab, warning when its environment is gone', async () => {
    const { plans, collection, messages, runs } = setup()
    plans.openNaming('create')
    await plans.named('Smoke')
    runs.environmentOf.mockReturnValue({ environment: null, missing: true })
    plans.runFromList(collection.ExecutionPlans[0])
    await vi.waitFor(() => expect(runs.run).toHaveBeenCalled())
    expect(messages.warning).toHaveBeenCalledWith('plans.environmentMissing')
  })

  it('does nothing without a collection', async () => {
    const { plans } = setup(null)
    plans.openNaming('create')
    expect(plans.naming.show).toBe(false)
    expect(plans.nameProblem('x')).toBeNull()
  })
})
