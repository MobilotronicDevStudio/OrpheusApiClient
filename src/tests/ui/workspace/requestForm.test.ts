import { describe, expect, it } from 'vitest'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ApiBodyType } from '@shared/models/api/apiBodyType'
import { OAuth2AuthConfig } from '@shared/authentication/authConfig'
import { ValueOrVariable } from '@shared/common/valueOrVariable'
import { RequestFormMapper } from '@/ui/workspace/requestForm'

const mapper = new RequestFormMapper({ defaultBodyName: () => 'Default', newVersionName: () => 'Version' })

function request(init: object = {}): ApiRequest {
  return ApiRequest.fromObject({
    Verb: 'POST',
    URL: 'https://shop.test/orders',
    Headers: { items: { Accept: 'application/json' } },
    QueryParams: { items: { page: '2' } },
    Variables: { items: { orderId: '42' } },
    Body: {
      items: {
        json: { items: { type: ApiBodyType.JSON, content: '{"a":1}' } },
        form: { items: { type: ApiBodyType.FORM_DATA, content: { items: { name: 'Ada' } } } },
      },
    },
    SelectedBodyVersion: 'form',
    Script: [{ name: 'Smoke', preRequestScript: 'pre()', postRequestScript: 'post()' }, { name: 'Full', preRequestScript: '', postRequestScript: 'all()' }],
    SelectedScriptVersion: 'Full',
    ...init,
  })
}

describe('RequestFormMapper', () => {
  it('turns a request into its form', () => {
    const form = mapper.toForm(request())
    expect(form.verb).toBe('POST')
    expect(form.headers).toEqual([{ key: 'Accept', value: 'application/json' }])
    expect(form.body.selected).toBe('form')
    expect(form.body.versions).toEqual([
      { name: 'json', bodyType: ApiBodyType.JSON, rawContent: '{"a":1}', formData: [] },
      { name: 'form', bodyType: ApiBodyType.FORM_DATA, rawContent: '', formData: [{ key: 'name', value: 'Ada' }] },
    ])
    expect(form.scripts.selected).toBe('Full')
    expect(form.scripts.versions.map(v => v.name)).toEqual(['Smoke', 'Full'])
  })

  it('writes an unedited form back without changing the request', () => {
    const original = request()
    const before = original.toJSONString()
    mapper.apply(mapper.toForm(original), original)
    expect(original.toJSONString()).toBe(before)
  })

  it('writes the edits back, dropping rows without a key', () => {
    const target = request()
    const form = mapper.toForm(target)
    form.url = 'https://shop.test/orders/{{orderId}}'
    form.headers.push({ key: ' ', value: 'typed but no key' })
    form.variables.push({ key: '{{ total }}', value: '9' })
    mapper.bodyVersions.current(form.body)!.formData.push({ key: 'age', value: '36' })
    mapper.apply(form, target)

    expect(target.URL).toBe('https://shop.test/orders/{{orderId}}')
    expect(target.Headers.keys()).toEqual(['Accept'])
    expect(target.Variables.get('total')).toBe('9')
    expect(target.Body?.get('form').get('content').items).toEqual({ name: 'Ada', age: '36' })
  })

  it('keeps edits in the form away from the request until applied', () => {
    const target = request()
    const form = mapper.toForm(target)
    form.headers[0].value = 'text/plain'
    form.scripts.versions[0].preRequestScript = 'changed()'
    expect(target.Headers.get('Accept')).toBe('application/json')
    expect(target.Script?.get('Smoke')?.preRequestScript).toBe('pre()')
  })

  it('reads a body saved before versions existed as one version', () => {
    const form = mapper.toForm(request({ Body: { items: { type: ApiBodyType.RAW, content: 'hello' } }, SelectedBodyVersion: '' }))
    expect(form.body).toEqual({ versions: [{ name: 'Default', bodyType: ApiBodyType.RAW, rawContent: 'hello', formData: [] }], selected: 'Default' })
  })

  it('shows the first version when the saved selection is gone', () => {
    const form = mapper.toForm(request({ SelectedBodyVersion: 'missing', SelectedScriptVersion: 'missing' }))
    expect(form.body.selected).toBe('json')
    expect(form.scripts.selected).toBe('Smoke')
  })

  it('gives a request without scripts one empty script version', () => {
    const form = mapper.toForm(request({ Script: [] }))
    expect(form.scripts).toEqual({ versions: [{ name: 'Default', preRequestScript: '', postRequestScript: '' }], selected: 'Default' })
  })

  it('saves no body when every version is removed', () => {
    const target = request()
    const form = mapper.toForm(target)
    mapper.bodyVersions.remove(form.body)
    mapper.bodyVersions.remove(form.body)
    mapper.apply(form, target)
    expect(target.Body).toBeUndefined()
    expect(target.SelectedBodyVersion).toBe('')
  })

  it('keeps the OAuth token while the settings stay the same, and drops it when they change', () => {
    const auth = new OAuth2AuthConfig({ clientId: new ValueOrVariable('app') })
    auth.token = { accessToken: 'secret' } as OAuth2AuthConfig['token']
    const target = request({ Auth: JSON.parse(JSON.stringify(auth)) })

    mapper.apply(mapper.toForm(target), target)
    expect((target.Auth as OAuth2AuthConfig).token?.accessToken).toBe('secret')

    const form = mapper.toForm(target)
    ;(form.auth as OAuth2AuthConfig).clientId = new ValueOrVariable('other')
    mapper.apply(form, target)
    expect((target.Auth as OAuth2AuthConfig).token).toBeUndefined()
  })
})
