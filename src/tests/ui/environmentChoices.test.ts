import { describe, expect, it } from 'vitest'
import { choiceFor, forgetEnvironment, parseChoices } from '@/ui/environmentChoices'

const environments = [{ Id: 'env-local' }, { Id: 'env-staging' }]

describe('the environment remembered for a collection', () => {
  it('is the one picked for it', () => {
    expect(choiceFor({ 'col-a': 'env-staging' }, 'col-a', environments)).toEqual({ Id: 'env-staging' })
  })

  it('is none when none was picked for it', () => {
    expect(choiceFor({ 'col-a': null }, 'col-a', environments)).toBeNull()
  })

  it('is not there for a collection with no choice, or a choice since deleted', () => {
    expect(choiceFor({}, 'col-a', environments)).toBeUndefined()
    expect(choiceFor({ 'col-a': 'env-gone' }, 'col-a', environments)).toBeUndefined()
  })

  it('is forgotten everywhere when its environment is deleted', () => {
    const choices = { 'col-a': 'env-local', 'col-b': 'env-staging', 'col-c': 'env-local', 'col-d': null }
    expect(forgetEnvironment(choices, 'env-local')).toEqual({ 'col-b': 'env-staging', 'col-d': null })
  })

  it('keeps only well-formed entries from the index file', () => {
    expect(parseChoices({ 'col-a': 'env-local', 'col-b': null, 'col-c': 42, 'col-d': {} })).toEqual({ 'col-a': 'env-local', 'col-b': null })
    expect(parseChoices(undefined)).toEqual({})
    expect(parseChoices(['env-local'])).toEqual({})
  })
})
