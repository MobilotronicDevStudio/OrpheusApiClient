import { describe, expect, it } from 'vitest'
import { VersionNameCommon } from '@/ui/workspace/versionNameCommon'

const versions = () => [{ name: 'Default' }, { name: 'Smoke' }, { name: '' }]

describe('VersionNameCommon', () => {
  it('knows a name another version already has', () => {
    const list = versions()
    expect(VersionNameCommon.isTaken(list, list[0], 'Smoke')).toBe(true)
    expect(VersionNameCommon.isTaken(list, list[0], 'Default')).toBe(false)
    expect(VersionNameCommon.isTaken(list, list[0], 'Other')).toBe(false)
  })

  it('makes a unique name from a base', () => {
    expect(VersionNameCommon.uniqueName(['A'], 'New')).toBe('New')
    expect(VersionNameCommon.uniqueName(['New', 'New 2'], 'New')).toBe('New 3')
  })

  it('fills blank names with unique ones, keeping the selection on the same version', () => {
    const filled = VersionNameCommon.fillBlankNames([{ name: ' Default ' }, { name: '' }, { name: '  ' }, { name: 'Version' }], '  ', 'Version')
    expect(filled.versions.map(v => v.name)).toEqual(['Default', 'Version 2', 'Version 3', 'Version'])
    expect(filled.selected).toBe('Version 3')
  })

  it('keeps every other field of a version', () => {
    const filled = VersionNameCommon.fillBlankNames([{ name: '', body: 'x' }], 'other', 'New')
    expect(filled.versions).toEqual([{ name: 'New', body: 'x' }])
    expect(filled.selected).toBe('other')
  })
})
