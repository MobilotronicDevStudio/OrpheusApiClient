/**
 * Auth is inherited from the nearest folder that sets one, then the
 * collection, and a preview resolves it exactly as a send does.
 */
import { describe, expect, it } from 'vitest'
import { ApiRequestRunner, type OutgoingRequest } from '@shared/api/apiRequestRunner'
import type { RequestExecutor } from '@shared/api/requestExecutor'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { ApiRequest } from '@shared/models/api/apiRequest'
import {
  ApiKeyAuthConfig,
  BasicAuthConfig,
  BearerAuthConfig,
  InheritAuthConfig,
  NoneAuthConfig,
  type AuthConfig,
} from '@shared/authentication/authConfig'
import { ValueOrVariable } from '@shared/common/valueOrVariable'
import { inProcessScripts } from '@shared/scripting/scriptRunner'

function setup() {
  const sent: OutgoingRequest[] = []
  const executor = {
    execute: async (resolved: OutgoingRequest) => {
      sent.push({ url: resolved.url, method: resolved.method, headers: { ...resolved.headers }, body: resolved.body })
      return { success: true, status: 200, statusText: 'OK', headers: {} }
    },
  } as unknown as RequestExecutor
  const environment = new ApiEnvironment('dev', 'Dev')
  environment.Variables.set('token', 'env-token')
  environment.Variables.set('user', 'ada')
  return { runner: new ApiRequestRunner(executor, inProcessScripts), sent, environment }
}

function tree(outer: AuthConfig, inner: AuthConfig, collectionAuth: AuthConfig) {
  const request = new ApiRequest()
  request.URL = 'https://api.example.com/x'
  request.Auth = new InheritAuthConfig()
  const innerFolder = new ApiCollectionFolder('Inner')
  innerFolder.Auth = inner
  innerFolder.Requests = [request]
  const outerFolder = new ApiCollectionFolder('Outer')
  outerFolder.Auth = outer
  outerFolder.Folders = [innerFolder]
  const collection = new ApiCollection('C', '', 'col-c')
  collection.Auth = collectionAuth
  collection.Folders = [outerFolder]
  return { request, options: { collection, folderPath: [outerFolder, innerFolder] } }
}

const bearer = (value: string) => new BearerAuthConfig(ValueOrVariable.fromValue(value))

describe('inherited auth', () => {
  it.each([
    ['the nearest folder', bearer('inner'), 'Bearer inner'],
    ['the outer folder when the inner one inherits', new InheritAuthConfig(), 'Bearer outer'],
  ])('comes from %s', async (_label, inner, expected) => {
    const { runner, sent, environment } = setup()
    const { request, options } = tree(bearer('outer'), inner, bearer('collection'))
    await runner.run(request, environment, options)
    expect(sent[0].headers.Authorization).toBe(expected)
  })

  it('comes from the collection when every folder inherits', async () => {
    const { runner, sent, environment } = setup()
    const { request, options } = tree(new InheritAuthConfig(), new InheritAuthConfig(), bearer('{{token}}'))
    await runner.run(request, environment, options)
    expect(sent[0].headers.Authorization).toBe('Bearer env-token')
  })

  it('stops at a folder that sets no auth', async () => {
    const { runner, sent, environment } = setup()
    const { request, options } = tree(bearer('outer'), new NoneAuthConfig(), bearer('collection'))
    await runner.run(request, environment, options)
    expect(sent[0].headers.Authorization).toBeUndefined()
  })

  it.each<[string, AuthConfig]>([
    ['bearer', bearer('{{token}}')],
    ['basic', new BasicAuthConfig(ValueOrVariable.fromVariable('user'), ValueOrVariable.fromValue('pw'))],
    ['api key', new ApiKeyAuthConfig(ValueOrVariable.fromValue('{{token}}'), ValueOrVariable.fromValue('X-Key'))],
  ])('resolves %s auth the same in a preview as in a send', async (_label, auth) => {
    const { runner, sent, environment } = setup()
    const { request, options } = tree(auth, new InheritAuthConfig(), new NoneAuthConfig())
    const preview = await runner.resolveForPreview(request, environment, options)
    await runner.run(request, environment, options)
    expect(preview.headers).toEqual(sent[0].headers)
    expect(preview.url).toBe(sent[0].url)
  })
})
