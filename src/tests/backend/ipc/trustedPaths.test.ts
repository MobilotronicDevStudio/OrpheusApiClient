import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { TrustedPaths } from '@/backend/ipc/trustedPaths'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'

const data = path.resolve('orpheus-data')

describe('TrustedPaths', () => {
  it('trusts files inside the data folder', () => {
    const paths = new TrustedPaths(() => data)
    expect(paths.isTrusted(path.join(data, 'collections', 'a.json'))).toBe(true)
    expect(paths.isTrusted(data)).toBe(false)
    expect(paths.isTrusted(path.join(data, '..', 'elsewhere.json'))).toBe(false)
    expect(paths.isTrusted(path.join(data + '-other', 'a.json'))).toBe(false)
  })

  it('trusts only the other paths it was given', () => {
    const paths = new TrustedPaths(() => data)
    const chosen = path.resolve('projects', 'api.json')
    expect(paths.isTrusted(chosen)).toBe(false)
    paths.approve(chosen)
    expect(paths.isTrusted(chosen)).toBe(true)
    expect(paths.isTrusted(path.resolve('projects', 'other.json'))).toBe(false)
  })

  it('rejects anything that is not a path', () => {
    const paths = new TrustedPaths(() => data)
    for (const value of [undefined, null, '', 42, {}]) expect(paths.isTrusted(value)).toBe(false)
  })

  it('ignores case on Windows', () => {
    const paths = new TrustedPaths(() => data, 'win32')
    paths.approve(path.resolve('Projects', 'API.json'))
    expect(paths.isTrusted(path.resolve('projects', 'api.json'))).toBe(true)
  })
})

describe('a path inside a file', () => {
  it('is not read from a collection', () => {
    const json = JSON.stringify({ ...JSON.parse(new ApiCollection('Shared', '').toJSONString()), Path: '/home/user/.bashrc' })
    expect(ApiCollection.fromJSON(json).Path).toBeUndefined()
  })

  it('is not read from an environment', () => {
    expect(ApiEnvironment.fromObject({ Id: 'e', Name: 'Dev', Path: '/home/user/.bashrc' }).Path).toBeUndefined()
  })
})
