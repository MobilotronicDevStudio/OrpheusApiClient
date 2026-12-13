import { describe, expect, it } from 'vitest'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon'
import { InvariantSuite } from '@shared/models/api/invariantSuite'
import { SuiteDraft } from '@/ui/workspace/suiteDraft'
import { setScript } from '../../scriptHelpers'

/** Bank: reset, open (sets accountId), Accounts/[transfer (uses from, to, amount), list] */
function bank() {
  const reset = ApiRequest.fromObject({ Name: 'reset', URL: '{{baseUrl}}/reset' })
  const open = ApiRequest.fromObject({ Name: 'open', URL: '{{baseUrl}}/accounts' })
  setScript(open, { postRequestScript: "orpheus.collectionVariables.set('accountId', orpheus.response.data.id)" })
  const transfer = ApiRequest.fromObject({ Name: 'transfer', URL: '{{baseUrl}}/transfers/{{from}}/{{to}}?amount={{amount}}' })
  const list = ApiRequest.fromObject({ Name: 'list', URL: '{{baseUrl}}/accounts' })
  const accounts = new ApiCollectionFolder('Accounts')
  accounts.Requests = [transfer, list]
  const collection = new ApiCollection('Bank', '', 'col-bank')
  collection.Requests = [reset, open]
  collection.Folders = [accounts]
  const suite = new InvariantSuite('Money', 'suite-1')
  suite.SavedFailures = [{ Id: 'failure-1', Rule: 'money', Steps: [], Seed: 3, FoundAt: '' }]
  collection.InvariantSuites = [suite]
  return { collection, suite, reset, open, transfer, list, accounts, draft: new SuiteDraft({ collection, suite }) }
}

describe('SuiteDraft', () => {
  it('adds requests to each list, a folder as its requests, never the same one twice', () => {
    const { draft, reset, open, accounts, list } = bank()
    draft.addRequests('setup', [{ kind: 'request', id: reset.Id }])
    draft.addRequests('actions', [{ kind: 'request', id: open.Id }, { kind: 'folder', id: accounts.Id }, { kind: 'request', id: open.Id }])
    const rule = draft.addRule('money')
    draft.addReads(rule.Id, [{ kind: 'request', id: list.Id }, { kind: 'folder', id: accounts.Id }])
    expect(draft.refViews('actions').map(view => [view.name, view.location, (view.ref as { Weight: number }).Weight])).toEqual([
      ['open', '', 1], ['transfer', 'Accounts', 1], ['list', 'Accounts', 1],
    ])
    expect(draft.refViews('setup').map(view => view.name)).toEqual(['reset'])
    expect(draft.readViews(rule.Id).map(view => view.name)).toEqual(['list', 'transfer'])
    expect(draft.isDirty).toBe(true)
  })

  it('shows what each request needs and sets', () => {
    const { draft, open, transfer } = bank()
    draft.addRequests('actions', [{ kind: 'request', id: open.Id }, { kind: 'request', id: transfer.Id }])
    const [openView, transferView] = draft.refViews('actions')
    expect(openView.sets).toEqual(['accountId'])
    expect(transferView.uses).toEqual(expect.arrayContaining(['baseUrl', 'from', 'to', 'amount']))
    expect(draft.producedVariables).toEqual(['accountId'])
  })

  it('names inputs uniquely, and switches a generator with its defaults', () => {
    const { draft, open } = bank()
    draft.addRequests('actions', [{ kind: 'request', id: open.Id }])
    expect(draft.addInput('  amount ')).toBe(true)
    expect(draft.inputProblem('amount')).toBe('taken')
    expect(draft.inputProblem(' ')).toBe('empty')
    expect(draft.addInput('amount')).toBe(false)
    expect(draft.form.inputs).toEqual([{ Name: 'amount', Generator: { Kind: 'integer', Min: 0, Max: 100 } }])

    draft.setGeneratorKind(0, 'fromPool')
    expect(draft.form.inputs[0].Generator).toEqual({ Kind: 'fromPool', Pool: 'accountId' })
    draft.setGeneratorKind(0, 'decimal')
    expect(draft.form.inputs[0].Generator).toEqual({ Kind: 'decimal', Min: 0, Max: 100, Places: 2 })
  })

  it('says what stops it from running, inputs that would not save included', () => {
    const { draft, open } = bank()
    expect(draft.problems).toEqual(['The suite has no actions to pick from.'])
    draft.addRequests('actions', [{ kind: 'request', id: open.Id }])
    draft.addInput('id', 'fromPool')
    expect(draft.poolVariablesOf(0)).toEqual(['accountId'])
    draft.form.inputs[0].Generator = { Kind: 'fromPool', Pool: '' }
    draft.addInput('kind', 'oneOf')
    ;(draft.form.inputs[1].Generator as { Values: unknown[] }).Values = []
    expect(draft.problems).toEqual([
      'The input "id" needs a variable a step sets earlier.',
      'The input "kind" has no values to pick from.',
    ])
  })

  it('moves setup and probes, and clamps action weights', () => {
    const { draft, reset, open, list } = bank()
    draft.addRequests('setup', [{ kind: 'request', id: reset.Id }, { kind: 'request', id: open.Id }])
    draft.moveRef('setup', 1, 0)
    draft.moveRef('setup', 0, 99)
    expect(draft.refViews('setup').map(view => view.name)).toEqual(['reset', 'open'])
    draft.addRequests('actions', [{ kind: 'request', id: list.Id }])
    draft.setWeight(0, 250.4)
    expect(draft.form.actions[0].Weight).toBe(100)
    draft.setWeight(0, -3)
    expect(draft.form.actions[0].Weight).toBe(0)
    draft.removeRef('setup', 0)
    expect(draft.refViews('setup').map(view => view.name)).toEqual(['open'])
  })

  it('marks a request gone once deleted, keeping the name it had when saved', () => {
    const { draft, collection, open } = bank()
    draft.addRequests('actions', [{ kind: 'request', id: open.Id }])
    draft.save()
    CollectionTreeCommon.removeRequest(collection, open)
    expect(draft.refViews('actions')).toEqual([expect.objectContaining({ name: 'open', broken: true })])
    expect(draft.problems).toContain('The action "open" is no longer in the collection.')
  })

  it('runs as edited with the saved failures, and writes the edits only on save', () => {
    const { draft, suite, open } = bank()
    draft.form.name = '  Money v2 '
    draft.addRule('a')
    draft.addRule('a')
    draft.addRequests('actions', [{ kind: 'request', id: open.Id }])
    draft.form.pools.push({ Name: 'accounts', Variables: [' accountId ', ''] })

    const edited = draft.toSuite()
    expect([edited.Id, edited.Name, edited.Actions.length, edited.SavedFailures.length]).toEqual(['suite-1', 'Money v2', 1, 1])
    expect(edited.Pools).toEqual([{ Name: 'accounts', Variables: ['accountId'] }])
    expect(draft.ruleNames).toEqual(['a', 'a 2'])
    expect(edited.Rules.map(rule => rule.Name)).toEqual(['a', 'a 2'])
    expect(suite.Actions).toEqual([])

    draft.save()
    expect([suite.Name, suite.Actions[0].Name, draft.isDirty]).toEqual(['Money v2', 'open', false])
    expect(suite.SavedFailures).toHaveLength(1)
  })

  it('keeps edits through a rename made elsewhere, and reloads only when unedited', () => {
    const { draft, suite } = bank()
    draft.form.description = 'edited'
    suite.Name = 'Renamed'
    draft.adoptName()
    expect([draft.form.name, draft.form.description, draft.isDirty]).toEqual(['Renamed', 'edited', true])
    suite.Description = 'from elsewhere'
    draft.reload()
    expect(draft.form.description).toBe('edited')
    draft.form.description = ''
    draft.reload()
    expect(draft.form.description).toBe('from elsewhere')
  })
  it('says where each variable of a request gets its value, and how often it is picked', () => {
    const { draft, open, transfer, reset } = bank()
    draft.addRequests('actions', [{ kind: 'request', id: open.Id }, { kind: 'request', id: transfer.Id }])
    draft.setWeight(1, 3)
    expect([draft.actionShare(0), draft.actionShare(1)]).toEqual([25, 75])
    draft.addInput('amount', 'decimal')
    draft.addInput('from', 'fromPool')

    expect(draft.variableSources(transfer.Id, ['baseUrl', 'to'])).toEqual([
      { name: 'baseUrl', kind: 'known' },
      { name: 'from', kind: 'input', index: 1 },
      { name: 'to', kind: 'known' },
      { name: 'amount', kind: 'input', index: 0 },
    ])
    expect(draft.variableSources(transfer.Id, [])[2]).toEqual({ name: 'to', kind: 'missing' })

    // An input that takes a value set earlier gets a pool of its own, gone once nothing uses it.
    expect(draft.poolVariablesOf(1)).toEqual(['accountId'])
    draft.takeFromVariable(1, 'accountId')
    expect(draft.form.pools).toEqual([{ Name: 'accountId', Variables: ['accountId'] }])
    draft.removeInput(1)
    expect(draft.form.pools).toEqual([])

    // Inputs only a start request uses are kept apart from those of the requests tried.
    draft.addRequests('setup', [{ kind: 'request', id: reset.Id }])
    draft.addInput('tenant')
    expect(draft.otherInputs.map(index => draft.form.inputs[index].Name)).toEqual(['tenant'])
  })

  it('names rules apart, ignoring case, and edits what each reads', () => {
    const { draft, open, list } = bank()
    const rule = draft.addRule('Total holds')
    expect(draft.addRule('total holds').Name).toBe('total holds 2')
    expect(draft.ruleProblem('TOTAL HOLDS')).toBe('taken')
    expect(draft.ruleProblem('total holds', rule.Id)).toBeNull()
    expect(draft.ruleProblem('  ')).toBe('empty')

    draft.addReads(rule.Id, [{ kind: 'request', id: list.Id }, { kind: 'request', id: open.Id }])
    draft.moveRead(rule.Id, 1, 0)
    expect(draft.readViews(rule.Id).map(view => view.name)).toEqual(['open', 'list'])
    draft.removeRead(rule.Id, 0)
    expect(draft.readViews(rule.Id).map(view => view.name)).toEqual(['list'])

    draft.removeRule(rule.Id)
    expect(draft.ruleNames).toEqual(['total holds 2'])
    expect(draft.problems).toContain('The rule "total holds 2" has no code to check it.')
  })
})
