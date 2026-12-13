import { describe, expect, it } from 'vitest'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { ApiGlobals } from '@shared/models/api/apiGlobals'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { PostmanImporter } from '@shared/importExport/postmanConverter'

describe('secret flags survive persistence', () => {
  it('environment: round-trips Secrets and drops names with no variable', () => {
    const env = new ApiEnvironment('e1', 'Dev')
    env.Variables.set('tenant', 'acme')
    env.Variables.set('baseUrl', 'https://x')
    env.Secrets = ['tenant', 'gone']

    const json = env.toJSON()
    expect(json.Secrets).toEqual(['tenant'])

    const restored = ApiEnvironment.fromJSON(JSON.stringify(json))
    expect(restored.isSecret('tenant')).toBe(true)
    expect(restored.isSecret('baseUrl')).toBe(false)
  })

  it('environment: files without Secrets load, and are written back without the field', () => {
    const env = ApiEnvironment.fromObject({ Id: 'e', Name: 'Old', Variables: { a: '1' } })
    expect(env.Secrets).toEqual([])
    expect('Secrets' in env.toJSON()).toBe(false)
  })

  it('environment: clone is independent', () => {
    const env = new ApiEnvironment('e', 'n')
    env.Variables.set('k', 'v')
    env.Secrets = ['k']
    const copy = env.clone()
    copy.Secrets = []
    copy.Variables.set('k', 'changed')
    expect(env.isSecret('k')).toBe(true)
    expect(env.Variables.get('k')).toBe('v')
  })

  it('globals: round-trips Secrets', () => {
    const globals = new ApiGlobals()
    globals.Variables.set('machine', 'build-07')
    globals.Secrets = ['machine']
    expect(ApiGlobals.fromJSON(globals.toJSONString()).isSecret('machine')).toBe(true)
  })

  it('collection: round-trips Secrets', () => {
    const collection = new ApiCollection('c', '')
    collection.Variables.set('tenant', 'acme')
    collection.Secrets = ['tenant']
    expect(ApiCollection.fromJSON(collection.toJSONString()).isSecret('tenant')).toBe(true)
  })

  it('Postman import maps the secret variable type', () => {
    const env = PostmanImporter.importEnvironment({
      name: 'P',
      values: [
        { key: 'apiKey', value: 'k', type: 'secret', enabled: true },
        { key: 'host', value: 'h', type: 'default', enabled: true },
      ],
    })
    expect(env.Secrets).toEqual(['apiKey'])
  })
})
