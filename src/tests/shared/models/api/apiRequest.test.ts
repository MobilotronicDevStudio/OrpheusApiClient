import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { maskIds } from '../../../idHelpers'

const STOREFRONT = readFileSync(join(__dirname, '../../../../../samples/storefront/Storefront API.json'), 'utf8')

/** Saves and loads a request the way a collection file does. */
function roundTrip(request: ApiRequest): ApiRequest {
  return ApiRequest.fromJSON(request.toJSONString())
}

describe('ApiRequest round trip', () => {
  it('keeps the sample collection unchanged through save and load', () => {
    const loaded = ApiCollection.fromJSON(STOREFRONT)
    const saved = loaded.toJSONString()
    expect(ApiCollection.fromJSON(saved).toJSONString()).toBe(saved)
    expect(maskIds(JSON.parse(saved))).toMatchSnapshot()
  })

  it('keeps every scalar field', () => {
    const request = ApiRequest.fromObject({
      Id: 'req-1', VerifySSL: false, TimeoutMs: 2500, MaxResponseMB: 40, URL: '{{baseUrl}}/orders',
      Verb: 'POST', Name: 'Create order', Description: 'Places an order', AssistantEdited: true,
      SelectedBodyVersion: 'default',
    })
    expect(roundTrip(request).toJSON()).toMatchSnapshot()
  })

  it('keeps a saved id and gives one to a request saved without it', () => {
    expect(roundTrip(ApiRequest.fromObject({ Id: 'req-1' })).Id).toBe('req-1')
    const first = ApiRequest.fromObject({})
    const second = ApiRequest.fromObject({ Id: '  ' })
    expect(first.Id).toBeTruthy()
    expect(second.Id).toBeTruthy()
    expect(first.Id).not.toBe(second.Id)
  })

  it('copies a request as a different one', () => {
    const request = ApiRequest.fromObject({ Id: 'req-1', Name: 'Orders', URL: '/orders' })
    const copy = ApiRequest.copyOf(request)
    expect(copy).not.toBe(request)
    expect(copy.Id).not.toBe('req-1')
    expect({ ...copy.toJSON(), Id: 'req-1' }).toEqual(request.toJSON())
  })

  it('leaves MaxResponseMB and AssistantEdited out when unset', () => {
    const json = new ApiRequest().toJSON()
    expect('MaxResponseMB' in json).toBe(false)
    expect('AssistantEdited' in json).toBe(false)
  })

  it('restores headers, query parameters and variables', () => {
    const request = new ApiRequest()
    request.Headers.set('Accept', 'application/json')
    request.QueryParams.set('page', '2')
    request.Variables.set('orderId', 42)
    const loaded = roundTrip(request)
    expect(loaded.Headers.get('Accept')).toBe('application/json')
    expect(loaded.QueryParams.get('page')).toBe('2')
    expect(loaded.Variables.get('orderId')).toBe(42)
  })

  it('keeps script versions and the selected one', () => {
    const loaded = ApiRequest.fromObject({
      Script: [
        { name: 'Default', preRequestScript: 'pre()', postRequestScript: 'post()' },
        { name: 'Smoke', preRequestScript: '', postRequestScript: 'smoke()' },
        { name: '', preRequestScript: 'dropped' },
        null,
      ],
      SelectedScriptVersion: 'Smoke',
    })
    expect(loaded.Script?.keys()).toEqual(['Default', 'Smoke'])
    expect(loaded.RequestScript.postRequestScript).toBe('smoke()')
    expect(roundTrip(loaded).toJSON().Script).toMatchSnapshot()
  })

  it('selects the first script version when none is named', () => {
    const loaded = ApiRequest.fromObject({ Script: [{ name: 'Only', preRequestScript: 'a' }] })
    expect(loaded.SelectedScriptVersion).toBe('Only')
  })

  it('has an empty script when there are no versions', () => {
    const loaded = ApiRequest.fromObject({})
    expect(loaded.SelectedScriptVersion).toBe('')
    expect(loaded.RequestScript).toEqual({ name: '', preRequestScript: '', postRequestScript: '' })
  })

  it('keeps a versioned body with a form-data dictionary inside', () => {
    const loaded = ApiRequest.fromObject({
      Body: {
        items: {
          default: { items: { type: 'json', content: '{"a":1}' } },
          form: { items: { type: 'form-data', content: { items: { name: 'Ada', file: '@a.txt' } } } },
        },
      },
      SelectedBodyVersion: 'form',
    })
    expect(maskIds(JSON.parse(roundTrip(loaded).toJSONString()))).toMatchSnapshot()
  })

  it('keeps a legacy flat body as it was written', () => {
    const loaded = ApiRequest.fromObject({ Body: { items: { type: 'text', content: 'hello' } } })
    expect(loaded.Body?.get('type')).toBe('text')
    expect(loaded.Body?.get('content')).toBe('hello')
    expect(roundTrip(loaded).Body?.items).toEqual({ type: 'text', content: 'hello' })
  })

  it('falls back to defaults for a bare object', () => {
    expect({ ...ApiRequest.fromObject({}).toJSON(), Id: '<id>' }).toMatchSnapshot()
  })
})
