import { describe, expect, it } from 'vitest'
import { VersionList, type VersionSet } from '@/ui/workspace/versionList'

interface Version { name: string; text: string }

const optional = new VersionList<Version>({ keepOne: false, newName: () => 'Version', create: name => ({ name, text: '' }) })
const keepOne = new VersionList<Version>({ keepOne: true, newName: () => 'Version', create: (name, current) => ({ name, text: current?.text ?? '' }) })

const set = (selected = 'b'): VersionSet<Version> => ({ versions: [{ name: 'a', text: 'A' }, { name: 'b', text: 'B' }], selected })

describe('VersionList', () => {
  it('finds the selected version, or the first only when one must remain', () => {
    expect(optional.current(set())?.text).toBe('B')
    expect(optional.current(set('missing'))).toBeNull()
    expect(keepOne.current(set('missing'))?.text).toBe('A')
  })

  it('adds a version with a unique name and shows it', () => {
    const versions = set()
    optional.add(versions)
    optional.add(versions)
    expect(versions.versions.map(v => v.name)).toEqual(['a', 'b', 'Version', 'Version 2'])
    expect(versions.selected).toBe('Version 2')
  })

  it('passes the shown version to a new one', () => {
    const versions = set()
    keepOne.add(versions)
    expect(versions.versions[2]).toEqual({ name: 'Version', text: 'B' })
  })

  it('removes the current version and shows the one before it', () => {
    const versions = set()
    optional.remove(versions)
    expect(versions).toEqual({ versions: [{ name: 'a', text: 'A' }], selected: 'a' })
    optional.remove(versions)
    expect(versions).toEqual({ versions: [], selected: '' })
  })

  it('keeps the last version when one must remain', () => {
    const versions = set()
    keepOne.remove(versions)
    keepOne.remove(versions)
    expect(versions.versions.map(v => v.name)).toEqual(['a'])
    expect(keepOne.canRemove(versions)).toBe(false)
  })

  it('removes nothing when the selection matches no version', () => {
    const versions = set('missing')
    optional.remove(versions)
    expect(versions.versions).toHaveLength(2)
  })

  it('renames the current version, but not to a name another one has', () => {
    const versions = set()
    optional.rename(versions, 'a')
    expect(versions.selected).toBe('b')
    optional.rename(versions, '')
    optional.rename(versions, 'c')
    expect(versions).toEqual({ versions: [{ name: 'a', text: 'A' }, { name: 'c', text: 'B' }], selected: 'c' })
  })

  it('saves blank names as unique ones', () => {
    const versions = set()
    optional.rename(versions, '')
    expect(optional.saved(versions)).toEqual({ versions: [{ name: 'a', text: 'A' }, { name: 'Version', text: 'B' }], selected: 'Version' })
  })
})
