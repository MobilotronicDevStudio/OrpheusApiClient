import { describe, expect, it } from 'vitest'
import { ErrorCommon } from '@shared/common/errorCommon'

describe('ErrorCommon.messageOf', () => {
  it('returns the message of an Error', () => {
    expect(ErrorCommon.messageOf(new Error('disk full'))).toBe('disk full')
    expect(ErrorCommon.messageOf(new TypeError('bad type'), 'fallback')).toBe('bad type')
  })

  it('stringifies anything else', () => {
    expect(ErrorCommon.messageOf('plain text')).toBe('plain text')
    expect(ErrorCommon.messageOf(42)).toBe('42')
    expect(ErrorCommon.messageOf(undefined)).toBe('undefined')
  })

  it('uses the fallback for anything that is not an Error', () => {
    expect(ErrorCommon.messageOf('plain text', 'Unknown error occurred')).toBe('Unknown error occurred')
    expect(ErrorCommon.messageOf(null, 'Unknown error occurred')).toBe('Unknown error occurred')
  })
})
