import { describe, expect, it } from 'vitest'
import { Dictionary } from '@shared/common/dictionary'
import { ApiBodyType } from '@shared/models/api/apiBodyType'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ApiRequestCommon } from '@shared/models/api/apiRequestCommon'

function version(type: string, content: unknown): Dictionary<string, any> {
  const entry = new Dictionary<string, any>()
  entry.set('type', type)
  entry.set('content', content)
  return entry
}

function withVersions(selected: string, versions: Record<string, Dictionary<string, any>>): ApiRequest {
  const request = new ApiRequest()
  request.Body = new Dictionary<string, any>()
  for (const [name, entry] of Object.entries(versions)) request.Body.set(name, entry)
  request.SelectedBodyVersion = selected
  return request
}

describe('ApiRequestCommon', () => {
  it('sends the selected body version', () => {
    const request = withVersions('Second', { First: version('JSON', '{}'), Second: version('Raw', 'hi') })
    expect(ApiRequestCommon.selectedBodyVersionName(request)).toBe('Second')
    expect(ApiRequestCommon.selectedBody(request)).toEqual({ type: ApiBodyType.RAW, content: 'hi' })
  })

  it('falls back to the first version when the selection is missing', () => {
    const request = withVersions('Gone', { First: version('JSON', '{}'), Second: version('Raw', 'hi') })
    expect(ApiRequestCommon.selectedBodyVersionName(request)).toBe('First')
    expect(ApiRequestCommon.selectedBody(request)).toEqual({ type: ApiBodyType.JSON, content: '{}' })
  })

  it('treats a legacy flat body as its own single version', () => {
    const request = new ApiRequest()
    request.Body = version('raw', 'legacy')
    expect(ApiRequestCommon.isLegacyFlatBody(request.Body)).toBe(true)
    expect(ApiRequestCommon.selectedBodyVersionName(request)).toBeUndefined()
    expect(ApiRequestCommon.selectedBody(request)).toEqual({ type: ApiBodyType.RAW, content: 'legacy' })
  })

  it('has nothing to send without versions', () => {
    const request = new ApiRequest()
    expect(ApiRequestCommon.selectedBody(request)).toBeNull()
    request.Body = new Dictionary<string, any>()
    expect(ApiRequestCommon.selectedBody(request)).toBeNull()
  })

  it('reads versions and form fields in every stored shape', () => {
    expect(ApiRequestCommon.readBodyVersion({ items: { type: 'json', content: '1' } })).toEqual({ type: ApiBodyType.JSON, content: '1' })
    expect(ApiRequestCommon.readBodyVersion({ type: 'XML', content: '<a/>' })).toEqual({ type: ApiBodyType.XML, content: '<a/>' })
    expect(ApiRequestCommon.readBodyVersion(null)).toEqual({ type: ApiBodyType.NONE, content: undefined })
    expect(ApiRequestCommon.readBodyVersion({ type: 'unknown' })).toEqual({ type: ApiBodyType.NONE, content: undefined })

    const fields = new Dictionary<string, any>()
    fields.set('name', 'Ada')
    fields.set('age', 36)
    expect(ApiRequestCommon.readFormEntries(fields)).toEqual([['name', 'Ada'], ['age', '36']])
    expect(ApiRequestCommon.readFormEntries({ items: { a: null } })).toEqual([['a', '']])
    expect(ApiRequestCommon.readFormEntries('text')).toEqual([])
  })
})
