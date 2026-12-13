/**
 * A small workspace with a secret planted at every level the assistant's
 * secret collection must reach. Shared by the bridge and MCP server tests.
 */
import type { BridgeStateSource } from '@shared/assistant/rendererStateBridge'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiEnvironment } from '@shared/models/api/apiEnvironment'
import { ApiGlobals } from '@shared/models/api/apiGlobals'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { ExecutionPlan } from '@shared/models/api/executionPlan'
import { InvariantSuite } from '@shared/models/api/invariantSuite'
import { CookieJar } from '@shared/api/cookieJar'
import {
  ApiKeyAuthConfig,
  BasicAuthConfig,
  BearerAuthConfig,
  OAuth2AuthConfig,
} from '@shared/authentication/authConfig'
import { ValueOrVariable } from '@shared/common/valueOrVariable'

export const PLANTED_SECRETS = [
  'acme-tenant', 'env-token-value', 'prod-password', 'build-agent-7', 'collection-secret',
  'basic-password', 'bearer-literal', 'header-key-value', 'oauth-client-secret',
  'oauth-access', 'oauth-refresh', 'cookie-session-value', 'plan-key-value', 'row-password',
]

export function request(name: string, url = 'https://api.example.com/x'): ApiRequest {
  const r = new ApiRequest()
  r.Name = name
  r.URL = url
  return r
}

export function workspace(): BridgeStateSource {
  const dev = new ApiEnvironment('env-dev', 'Dev')
  dev.Variables.set('baseUrl', 'https://dev.example.com')
  dev.Variables.set('tenant', 'acme-tenant')
  dev.Variables.set('apiToken', 'env-token-value')
  dev.Secrets = ['tenant']

  const prod = new ApiEnvironment('env-prod', 'Prod')
  prod.Variables.set('password', 'prod-password')

  const globals = new ApiGlobals()
  globals.Variables.set('machine', 'build-agent-7')
  globals.Secrets = ['machine']

  const collection = new ApiCollection('Shop', '', 'col-1')
  collection.Variables.set('clientSecret', 'collection-secret')
  collection.Auth = new BasicAuthConfig(ValueOrVariable.fromValue('admin'), ValueOrVariable.fromValue('basic-password'))

  const root = request('Health')
  const withHeader = request('Orders')
  withHeader.Headers.set('X-Api-Key', 'header-key-value')
  withHeader.Headers.set('Accept', 'application/json')
  withHeader.Auth = new BearerAuthConfig(ValueOrVariable.fromValue('bearer-literal'))
  const viaVariable = request('Users')
  viaVariable.Auth = new ApiKeyAuthConfig(ValueOrVariable.fromVariable('apiToken'))
  collection.Requests.push(root)

  const folder = new ApiCollectionFolder('Admin')
  const oauth = new OAuth2AuthConfig()
  oauth.clientSecret = ValueOrVariable.fromValue('oauth-client-secret')
  oauth.token = { accessToken: 'oauth-access', refreshToken: 'oauth-refresh', tokenType: 'Bearer' }
  folder.Auth = oauth
  folder.Requests.push(withHeader, viaVariable)
  collection.Folders.push(folder)

  const plan = new ExecutionPlan('Smoke', 'plan-smoke')
  plan.Description = 'Checks that acme-tenant still answers'
  plan.Steps = [ExecutionPlan.newStep('request', root.Id), ExecutionPlan.newStep('folder', folder.Id), ExecutionPlan.newStep('request', 'gone')]
  plan.Variables.set('apiKey', 'plan-key-value')
  plan.Variables.set('page', '2')
  plan.DataRows = [{ user: 'ann', password: 'row-password' }]
  collection.ExecutionPlans.push(plan)

  const suite = new InvariantSuite('Money', 'suite-money')
  suite.Setup = [InvariantSuite.newStepRef(viaVariable.Id)]
  suite.Actions = [InvariantSuite.newAction(root.Id), InvariantSuite.newAction(withHeader.Id)]
  suite.Inputs = [{ Name: 'tenant', Generator: { Kind: 'oneOf', Values: ['acme-tenant'] } }]
  suite.Rules = [{ ...InvariantSuite.newRule('money is conserved', '// keep prod-password out\norpheus.expect(1).toBe(1)'), Reads: [InvariantSuite.newStepRef(viaVariable.Id)] }]
  collection.InvariantSuites.push(suite)

  const jar = new CookieJar()
  jar.upsert({ name: 'session', value: 'cookie-session-value', domain: 'example.com', path: '/', secure: true, httpOnly: true, hostOnly: true })

  return {
    collections: () => [collection],
    environments: () => [dev, prod],
    activeEnvironmentId: () => 'env-dev',
    globals: () => globals,
    cookieJar: () => jar,
  }
}
