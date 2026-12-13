/**
 * The NTLM path leaves the handshake to Chromium and only answers its login
 * challenge. Electron's net module is faked so each challenge can be checked.
 */
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Answer = string[] | undefined
const requests: FakeRequest[] = []

class FakeRequest extends EventEmitter {
  headers: Record<string, string> = {}
  setHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value }
  write() {}
  abort() {}
  end() { requests.push(this) }
  /** Raises a login challenge and returns what the runner answered. */
  challenge(info: Partial<{ isProxy: boolean; scheme: string; host: string }>): Answer {
    let answer: Answer
    this.emit('login', { isProxy: false, scheme: 'ntlm', host: 'intranet.local', port: 80, realm: '', ...info },
      (...args: string[]) => { answer = args.length ? args : undefined })
    return answer
  }
}

vi.mock('electron', () => ({ net: { request: () => new FakeRequest() } }))

const { MainProcessHttpExecutor } = await import('@/backend/api/mainProcessHttpExecutor')

function send(domain?: string) {
  void new MainProcessHttpExecutor().execute({
    method: 'GET', url: 'http://intranet.local/api', headers: {},
    ntlm: { username: 'alice', password: 'S3cret', domain },
  } as any)
  return requests.at(-1)!
}

beforeEach(() => { requests.length = 0 })

describe('NTLM credentials', () => {
  it('never sends them in a header', () => {
    expect(send('CORP').headers).not.toHaveProperty('authorization')
  })

  it('answers the server\'s NTLM or Negotiate challenge once', () => {
    expect(send('CORP').challenge({})).toEqual(['CORP\\alice', 'S3cret'])
    const request = send()
    expect(request.challenge({ scheme: 'Negotiate' })).toEqual(['alice', 'S3cret'])
    expect(request.challenge({})).toBeUndefined()
  })

  it.each([
    ['a Basic challenge', { scheme: 'basic' }],
    ['a proxy', { isProxy: true }],
    ['another host', { host: 'elsewhere.example' }],
  ])('refuses %s', (_name, info) => {
    expect(send('CORP').challenge(info)).toBeUndefined()
  })
})

describe('NTLM responses', () => {
  it('keep a cookie\'s Max-Age, as the regular path does', async () => {
    const pending = new MainProcessHttpExecutor().execute({
      method: 'GET', url: 'http://intranet.local/api', headers: {},
      ntlm: { username: 'alice', password: 'S3cret' },
    } as any)
    const request = requests.at(-1)!
    const response = Object.assign(new EventEmitter(), {
      statusCode: 200,
      statusMessage: 'OK',
      headers: { 'content-type': 'text/plain', 'set-cookie': ['session=abc; Max-Age=60; Path=/', 'gone=x; Max-Age=0'] },
    })
    request.emit('response', response)
    response.emit('data', Buffer.from('ok'))
    response.emit('end')

    const result = await pending
    expect(result.cookies?.map(c => [c.name, c.maxAgeSeconds])).toEqual([['session', 60], ['gone', 0]])
  })
})
