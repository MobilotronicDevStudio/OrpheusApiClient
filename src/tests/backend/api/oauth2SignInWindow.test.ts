/**
 * The app's OAuth sign-in window: it ends at the redirect URI and never
 * accepts a response for another sign-in. Electron's BrowserWindow is faked
 * so each test can navigate it.
 */
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OAuth2GrantType } from '@shared/authentication/authCommon'
import type { ResolvedOAuth2Config } from '@shared/api/oauth2'

class FakeWindow extends EventEmitter {
  webContents = new EventEmitter()
  loaded = ''
  destroyed = false
  constructor(readonly options: Record<string, unknown>) { super(); windows.push(this) }
  loadURL(url: string) { this.loaded = url; return Promise.resolve() }
  isDestroyed() { return this.destroyed }
  destroy() { this.destroyed = true }
  navigate(url: string, event = 'will-redirect') { this.webContents.emit(event, {}, url) }
}
const windows: FakeWindow[] = []

vi.mock('electron', () => ({ BrowserWindow: FakeWindow }))

const { WindowSignIn } = await import('@/backend/api/oauth2SignInWindow')

function config(overrides: Partial<ResolvedOAuth2Config> = {}): ResolvedOAuth2Config {
  return {
    grantType: OAuth2GrantType.AUTHORIZATION_CODE,
    authorizationUrl: 'https://auth.example.com/authorize',
    tokenUrl: 'https://auth.example.com/token',
    clientId: 'client',
    clientSecret: '',
    redirectUri: 'http://localhost:7777/callback',
    scope: 'read',
    usePkce: true,
    ...overrides,
  } as ResolvedOAuth2Config
}

function stateOf(window: FakeWindow): string {
  return new URL(window.loaded).searchParams.get('state')!
}

beforeEach(() => { windows.length = 0 })

describe('OAuth sign-in window', () => {
  it('returns the code and PKCE verifier when the provider redirects back', async () => {
    const pending = new WindowSignIn().signIn(config())
    await Promise.resolve()
    const window = windows[0]
    const url = new URL(window.loaded)
    expect(url.origin + url.pathname).toBe('https://auth.example.com/authorize')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')

    window.navigate(`http://localhost:7777/callback?code=abc&state=${stateOf(window)}`)
    const result = await pending
    expect(result.code).toBe('abc')
    expect(result.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(window.destroyed).toBe(true)
  })

  it('returns the token itself for an implicit grant, without PKCE', async () => {
    const pending = new WindowSignIn().signIn(config({ grantType: OAuth2GrantType.IMPLICIT }))
    await Promise.resolve()
    const window = windows[0]
    expect(new URL(window.loaded).searchParams.has('code_challenge')).toBe(false)
    window.navigate(`http://localhost:7777/callback#access_token=tok&token_type=Bearer&expires_in=60&state=${stateOf(window)}`, 'did-navigate')
    const result = await pending
    expect(result.token?.accessToken).toBe('tok')
    expect(result.codeVerifier).toBeUndefined()
  })

  it('ignores navigation that is not the redirect URI', async () => {
    const pending = new WindowSignIn().signIn(config())
    await Promise.resolve()
    const window = windows[0]
    window.navigate('https://auth.example.com/login', 'will-navigate')
    expect(window.destroyed).toBe(false)
    window.navigate(`http://localhost:7777/callback?code=late&state=${stateOf(window)}`)
    expect((await pending).code).toBe('late')
  })

  it('discards a response whose state does not match', async () => {
    const pending = new WindowSignIn().signIn(config())
    await Promise.resolve()
    windows[0].navigate('http://localhost:7777/callback?code=abc&state=forged')
    await expect(pending).rejects.toThrow(/state did not match/)
  })

  it('reports the provider\'s error', async () => {
    const pending = new WindowSignIn().signIn(config())
    await Promise.resolve()
    windows[0].navigate('http://localhost:7777/callback?error=access_denied&error_description=No%20thanks')
    await expect(pending).rejects.toThrow('access_denied: No thanks')
  })

  it('fails when the user closes the window', async () => {
    const pending = new WindowSignIn().signIn(config())
    await Promise.resolve()
    windows[0].emit('closed')
    await expect(pending).rejects.toThrow('closed before completing')
  })

  it('attaches to the parent window as a modal', async () => {
    const parent = {} as never
    void new WindowSignIn(parent).signIn(config()).catch(() => {})
    await Promise.resolve()
    expect(windows[0].options).toMatchObject({ parent, modal: true })
    windows[0].emit('closed')
  })

  it.each([
    ['an authorization URL', { authorizationUrl: '' }, 'No authorization URL'],
    ['a redirect URI', { redirectUri: '' }, 'No redirect URI'],
  ])('needs %s', async (_label, overrides, message) => {
    await expect(new WindowSignIn().signIn(config(overrides))).rejects.toThrow(message)
    expect(windows).toHaveLength(0)
  })
})
