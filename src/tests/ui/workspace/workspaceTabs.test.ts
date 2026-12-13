import { describe, expect, it } from 'vitest'
import { reactive } from 'vue'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { ExecutionPlan } from '@shared/models/api/executionPlan'
import { InvariantSuite } from '@shared/models/api/invariantSuite'
import { RequestFormMapper } from '@/ui/workspace/requestForm'
import { WorkspaceTabs, type WorkspaceTab } from '@/ui/workspace/workspaceTabs'
import { planTabClose } from '@/ui/workspace/tabClose'

const mapper = new RequestFormMapper({ defaultBodyName: () => 'Default', newVersionName: () => 'Version' })

function nameOf(tab: WorkspaceTab): string {
  if (tab.kind === 'request') return tab.request.Name
  return tab.kind === 'plan' ? tab.plan.Name : tab.suite.Name
}

function activeRequest(tabs: WorkspaceTabs): ApiRequest | null {
  const active = tabs.active
  return active?.kind === 'request' ? active.request : null
}

function withPlans(tabs: WorkspaceTabs, ...names: string[]) {
  const collection = reactive(new ApiCollection('Shop', '', 'col-shop')) as ApiCollection
  collection.ExecutionPlans = names.map((name, i) => new ExecutionPlan(name, `plan-${i}`))
  const plans = collection.ExecutionPlans
  plans.forEach(plan => tabs.openPlan(collection, plan))
  return { collection, plans }
}

// The app hands the workspace requests from its reactive store, never raw ones.
function setup(count = 3) {
  const closed: { name: string; stillOpen: string[] }[] = []
  const tabs: WorkspaceTabs = new WorkspaceTabs({
    mapper,
    onClosed: tab => closed.push({ name: nameOf(tab), stillOpen: tabs.all.map(nameOf) })
  })
  const requests = Array.from({ length: count }, (_, i) => reactive(ApiRequest.fromObject({ Name: `r${i}`, URL: `https://shop.test/${i}` })) as ApiRequest)
  requests.forEach(request => tabs.open(request))
  return { tabs, requests, closed, names: () => tabs.all.map(nameOf) }
}

describe('WorkspaceTabs', () => {
  it('opens a request once, activating its tab when it is opened again', () => {
    const { tabs, requests } = setup()
    expect(tabs.all).toHaveLength(3)
    expect(activeRequest(tabs)).toBe(requests[2])
    tabs.open(requests[0])
    expect(tabs.all).toHaveLength(3)
    expect(activeRequest(tabs)).toBe(requests[0])
  })

  it('activates the nearest tab when the active one closes', () => {
    const { tabs, requests, names } = setup()
    tabs.activeKey = tabs.find(requests[1])!.key
    tabs.close(tabs.find(requests[1])!)
    expect(names()).toEqual(['r0', 'r2'])
    expect(activeRequest(tabs)).toBe(requests[2])
    tabs.close(tabs.find(requests[2])!)
    expect(activeRequest(tabs)).toBe(requests[0])
    tabs.close(tabs.find(requests[0])!)
    expect(tabs.activeKey).toBe('')
  })

  it('keeps the active tab when another one closes', () => {
    const { tabs, requests } = setup()
    tabs.close(tabs.find(requests[0])!)
    expect(activeRequest(tabs)).toBe(requests[2])
  })

  it('closes the tabs a bulk close planned', () => {
    const { tabs, requests, names } = setup()
    tabs.closeMany(planTabClose('close-others', tabs.all.map(tab => tab.key), tabs.find(requests[0])!.key)!)
    expect(names()).toEqual(['r0'])
    expect(activeRequest(tabs)).toBe(requests[0])
  })

  // The parent saves the session from the open tabs when it hears of a close,
  // so a closed tab must already be gone by then.
  it('reports a closed tab once it is gone', () => {
    const { tabs, requests, closed } = setup()
    tabs.close(tabs.find(requests[2])!)
    tabs.closeMany(planTabClose('close-right', tabs.all.map(tab => tab.key), tabs.find(requests[0])!.key)!)
    expect(closed).toEqual([
      { name: 'r2', stillOpen: ['r0', 'r1'] },
      { name: 'r1', stillOpen: ['r0'] },
    ])
  })

  it('closes a tab without reporting it when the caller removes the request itself', () => {
    const { tabs, requests, closed, names } = setup()
    tabs.drop(requests[1])
    expect(names()).toEqual(['r0', 'r2'])
    expect(closed).toEqual([])
  })

  it('knows which tabs hold unsaved edits, until they are saved', () => {
    const { tabs, requests } = setup()
    const tab = tabs.find(requests[1])!
    tab.form.url = 'https://shop.test/changed'
    expect(tabs.isDirty(tab)).toBe(true)
    expect(tabs.unsavedCount).toBe(1)
    expect(requests[1].URL).toBe('https://shop.test/1')

    tabs.save(tab)
    expect(tabs.isDirty(tab)).toBe(false)
    expect(requests[1].URL).toBe('https://shop.test/changed')
  })

  it('applies edits for a send without marking them saved', () => {
    const { tabs, requests } = setup()
    const tab = tabs.find(requests[0])!
    tab.form.url = 'https://shop.test/sent'
    tabs.apply(tab)
    expect(requests[0].URL).toBe('https://shop.test/sent')
    expect(tabs.isDirty(tab)).toBe(true)
  })

  it('reloads a tab from its request only when it has no edits', () => {
    const { tabs, requests } = setup()
    requests[0].URL = 'https://shop.test/elsewhere'
    tabs.reload(requests[0])
    expect(tabs.find(requests[0])!.form.url).toBe('https://shop.test/elsewhere')

    const edited = tabs.find(requests[1])!
    edited.form.url = 'mine'
    requests[1].URL = 'https://shop.test/elsewhere'
    tabs.reload(requests[1])
    expect(edited.form.url).toBe('mine')
  })

  it('shows a response, which ends the loading state', () => {
    const { tabs, requests } = setup()
    tabs.setLoading(requests[0], true)
    expect(tabs.find(requests[0])!.isLoading).toBe(true)
    tabs.setResponse(requests[0], null)
    expect(tabs.find(requests[0])!.isLoading).toBe(false)
  })
})

describe('WorkspaceTabs with execution plans', () => {
  it('opens a plan once, beside the requests', () => {
    const { tabs, requests, names } = setup(1)
    const { collection, plans } = withPlans(tabs, 'Smoke', 'Nightly')
    expect(names()).toEqual(['r0', 'Smoke', 'Nightly'])
    expect(tabs.requests()).toEqual([requests[0]])
    tabs.openPlan(collection, plans[0])
    expect(tabs.all).toHaveLength(3)
    expect(tabs.active).toBe(tabs.findPlan(plans[0]))
    expect(activeRequest(tabs)).toBeNull()
  })

  it('tells a plan tab with unsaved edits, and saves them onto the plan', () => {
    const { tabs } = setup(1)
    const { plans } = withPlans(tabs, 'Smoke')
    const tab = tabs.findPlan(plans[0])!
    tab.draft.form.settings.Iterations = 3
    expect(tabs.isDirty(tab)).toBe(true)
    expect(tabs.unsavedCount).toBe(1)
    expect(plans[0].Settings.Iterations).toBe(1)

    tabs.save(tab)
    expect(tabs.isDirty(tab)).toBe(false)
    expect(plans[0].Settings.Iterations).toBe(3)
  })

  it('closes a plan tab and reports it, or drops it quietly', () => {
    const { tabs, closed, names } = setup(1)
    const { plans } = withPlans(tabs, 'Smoke', 'Nightly')
    tabs.close(tabs.findPlan(plans[0])!)
    tabs.dropPlan(plans[1])
    expect(names()).toEqual(['r0'])
    expect(closed).toEqual([{ name: 'Smoke', stillOpen: ['r0', 'Nightly'] }])
  })

  it('opens a suite once, tells its unsaved edits, saves them, and drops it quietly', () => {
    const { tabs, names } = setup(1)
    const collection = reactive(new ApiCollection('Bank', '', 'col-bank')) as ApiCollection
    collection.InvariantSuites = [new InvariantSuite('Money', 'suite-0')]
    const [suite] = collection.InvariantSuites
    const tab = tabs.openSuite(collection, suite)
    expect(tabs.openSuite(collection, suite)).toBe(tab)
    expect(names()).toEqual(['r0', 'Money'])
    expect([tabs.active, activeRequest(tabs)]).toEqual([tab, null])

    tab.draft.addRule('a')
    expect([tabs.isDirty(tab), tabs.unsavedCount]).toEqual([true, 1])
    tabs.save(tab)
    expect([tabs.isDirty(tab), suite.Rules.map(rule => rule.Name)]).toEqual([false, ['a']])

    tabs.dropSuite(suite)
    expect(names()).toEqual(['r0'])
    expect(tabs.findSuite(suite)).toBeNull()
  })
})
