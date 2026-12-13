import { describe, expect, it } from 'vitest'
import { isCredentialName, isSensitiveHeader, isSensitiveName, REDACTED, Sanitizer, secretsFromVariables } from '@shared/assistant/sanitizer'

const TOKEN = 's3cr3t-T0ken/with+chars='
const sanitizer = new Sanitizer([{ name: 'apiToken', value: TOKEN }])

describe('isSensitiveName', () => {
  it.each([
    'password', 'Password', 'db_password', 'passwd', 'client_secret', 'clientSecret',
    'access_token', 'accessToken', 'refreshToken', 'x-api-key', 'apiKey', 'API_KEY',
    'Authorization', 'auth', 'basic-auth', 'credentials', 'privateKey', 'private_key',
    'signature', 'Set-Cookie', 'sessionId', 'JSESSIONID', 'pwd', 'pin', 'otp', 'jwt',
  ])('treats %s as sensitive', name => {
    expect(isSensitiveName(name)).toBe(true)
  })

  it.each([
    'author', 'authorName', 'passenger', 'bypass', 'footprint', 'username', 'email',
    'id', 'name', 'status', 'keyboard', 'primaryKey', 'spinner', 'baseUrl',
  ])('leaves %s alone', name => {
    expect(isSensitiveName(name)).toBe(false)
  })
})

describe('known secret values', () => {
  it('redacts the raw value wherever it appears, naming its source', () => {
    expect(sanitizer.sanitizeText(`token is ${TOKEN}, again ${TOKEN}`))
      .toBe('token is [REDACTED:apiToken], again [REDACTED:apiToken]')
  })

  it('redacts the percent-encoded form', () => {
    expect(sanitizer.sanitizeText(`?t=${encodeURIComponent(TOKEN)}`)).toBe('?t=[REDACTED:apiToken]')
  })

  it('redacts base64 and base64url forms', () => {
    const b64 = btoa(TOKEN)
    const b64url = b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    expect(sanitizer.sanitizeText(b64)).toBe('[REDACTED:apiToken]')
    expect(sanitizer.sanitizeText(b64url)).toBe('[REDACTED:apiToken]')
  })

  it('redacts the JSON-escaped form of a secret containing quotes or backslashes', () => {
    const s = new Sanitizer([{ name: 'pw', value: 'a"b\\c-d' }])
    expect(s.sanitizeText(JSON.stringify({ echo: 'a"b\\c-d' }))).toBe('{"echo":"[REDACTED:pw]"}')
  })

  it('replaces a longer secret whole when it contains a shorter one', () => {
    const s = new Sanitizer([{ name: 'short', value: 'abcd' }, { name: 'long', value: 'abcdefgh' }])
    expect(s.sanitizeText('abcdefgh abcd')).toBe('[REDACTED:long] [REDACTED:short]')
  })

  it('does not search for values shorter than the minimum length', () => {
    const s = new Sanitizer([{ name: 'flag', value: 'on' }])
    expect(s.sanitizeText('turn it on')).toBe('turn it on')
  })

  it('treats regex metacharacters in secrets literally', () => {
    const s = new Sanitizer([{ name: 'p', value: 'a.b*c(d)' }])
    expect(s.sanitizeText('xa.b*c(d)y axbbbc(d)')).toBe('x[REDACTED:p]y axbbbc(d)')
  })
})

describe('headers', () => {
  it('redacts auth and cookie headers by name, whatever the value', () => {
    expect(new Sanitizer().sanitizeHeaders({
      Authorization: 'Basic dXNlcjpwYXNz',
      'proxy-authorization': 'x',
      Cookie: 'a=1',
      'set-cookie': ['sid=1; HttpOnly', 'b=2'],
      'X-API-Key': 'k',
      'X-Session-Token': 't',
      'Content-Type': 'application/json',
    })).toEqual({
      Authorization: REDACTED,
      'proxy-authorization': REDACTED,
      Cookie: REDACTED,
      'set-cookie': REDACTED,
      'X-API-Key': REDACTED,
      'X-Session-Token': REDACTED,
      'Content-Type': 'application/json',
    })
  })

  it('still scans ordinary headers for known secrets', () => {
    expect(sanitizer.sanitizeHeaders({ Location: `/cb?code=${TOKEN}` }))
      .toEqual({ Location: '/cb?code=[REDACTED:apiToken]' })
  })
})

describe('JSON bodies', () => {
  it('redacts values under sensitive keys at any depth, whatever their type', () => {
    expect(new Sanitizer().sanitizeJson({
      user: { name: 'Ann', password: 'hunter22', auth: { type: 'basic', user: 'x' } },
      items: [{ id: 1, access_token: 'abc' }, { id: 2, pin: 1234 }],
      author: 'Jo',
    })).toEqual({
      user: { name: 'Ann', password: REDACTED, auth: REDACTED },
      items: [{ id: 1, access_token: REDACTED }, { id: 2, pin: REDACTED }],
      author: 'Jo',
    })
  })

  it('redacts known secrets inside ordinary string values', () => {
    expect(sanitizer.sanitizeJson({ echo: `Bearer-less ${TOKEN}` }))
      .toEqual({ echo: 'Bearer-less [REDACTED:apiToken]' })
  })

  it('does not modify its input', () => {
    const input = { password: 'x' }
    new Sanitizer().sanitizeJson(input)
    expect(input).toEqual({ password: 'x' })
  })

  it('sanitizes a JSON body by content type, and an untyped body that looks like JSON', () => {
    const body = JSON.stringify({ token: 'abc', ok: true })
    const expected = JSON.stringify({ token: REDACTED, ok: true }, null, 2)
    expect(new Sanitizer().sanitizeBody(body, 'application/json; charset=utf-8')).toBe(expected)
    expect(new Sanitizer().sanitizeBody(body)).toBe(expected)
  })

  it('falls back to text when a JSON body does not parse', () => {
    expect(sanitizer.sanitizeBody(`{ broken ${TOKEN}`, 'application/json'))
      .toBe('{ broken [REDACTED:apiToken]')
  })
})

describe('form bodies and URLs', () => {
  it('redacts sensitive form fields', () => {
    const out = new Sanitizer().sanitizeBody('username=ann&password=hunter2&grant_type=password',
      'application/x-www-form-urlencoded')
    expect(new URLSearchParams(out).get('password')).toBe(REDACTED)
    expect(new URLSearchParams(out).get('username')).toBe('ann')
    expect(new URLSearchParams(out).get('grant_type')).toBe('password')
  })

  it('redacts URL credentials and sensitive query parameters', () => {
    const out = new Sanitizer().sanitizeUrl('https://ann:hunter2@api.example.com/x?api_key=k&page=2')
    const url = new URL(out)
    expect(url.username).toBe(encodeURIComponent(REDACTED))
    expect(url.password).toBe(encodeURIComponent(REDACTED))
    expect(url.searchParams.get('api_key')).toBe(REDACTED)
    expect(url.searchParams.get('page')).toBe('2')
  })

  it('keeps {{placeholders}} in a URL readable rather than percent-encoded', () => {
    expect(new Sanitizer().sanitizeUrl('https://dogapi.dog/api/v2/breeds/{{breed_id}}?page={{page}}&token=abc'))
      .toBe(`https://dogapi.dog/api/v2/breeds/{{breed_id}}?page={{page}}&token=${REDACTED}`)
    expect(new Sanitizer().sanitizeUrl('https://dogapi.dog/api/v2/groups/{id}')).toBe('https://dogapi.dog/api/v2/groups/{id}')
  })

  it('treats an unparseable URL template as text', () => {
    expect(sanitizer.sanitizeUrl(`{{baseUrl}}/x?t=${TOKEN}`)).toBe('{{baseUrl}}/x?t=[REDACTED:apiToken]')
  })
})

describe('secret-shaped values', () => {
  it('redacts JWTs', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJlLXZhbHVl'
    expect(new Sanitizer().sanitizeText(`id=${jwt};`)).toBe(`id=${REDACTED};`)
  })

  it('redacts credentials after an auth scheme but keeps the scheme', () => {
    expect(new Sanitizer().sanitizeText('sent Bearer abcdefgh12345 then Basic dXNlcjpwYXNzd29yZA=='))
      .toBe(`sent Bearer ${REDACTED} then Basic ${REDACTED}`)
  })

  it('redacts private key blocks', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nIBAAKC\n-----END RSA PRIVATE KEY-----'
    expect(new Sanitizer().sanitizeText(`key:\n${pem}\nend`)).toBe(`key:\n${REDACTED}\nend`)
  })

  it('redacts sensitive pairs in JSON-like text that does not parse', () => {
    const template = '{ "user": "ann", "password": "hunter2", "id": {{id}} }'
    expect(new Sanitizer().sanitizeText(template))
      .toBe(`{ "user": "ann", "password": "${REDACTED}", "id": {{id}} }`)
  })

  it('redacts sensitive key=value pairs in text, and leaves others', () => {
    expect(new Sanitizer().sanitizeText('POST /login?user=ann&password=hunter2&grant_type=password failed'))
      .toBe(`POST /login?user=ann&password=${REDACTED}&grant_type=password failed`)
    expect(new Sanitizer().sanitizeText('retry with api_key=abc123 later'))
      .toBe(`retry with api_key=${REDACTED} later`)
  })

  it('leaves ordinary prose alone', () => {
    const text = 'The bearer of this note may pass. Basic plan costs 10.'
    expect(new Sanitizer().sanitizeText(text)).toBe(text)
  })
})

describe('secretsFromVariables', () => {
  it('includes variables marked secret and those with sensitive names, skipping empty values', () => {
    expect(secretsFromVariables([
      { name: 'baseUrl', value: 'https://api.example.com' },
      { name: 'tenant', value: 'acme-corp', secret: true },
      { name: 'clientSecret', value: 'xyz123' },
      { name: 'pin', value: 4321 },
      { name: 'apiKey', value: '' },
    ])).toEqual([
      { name: 'tenant', value: 'acme-corp' },
      { name: 'clientSecret', value: 'xyz123' },
      { name: 'pin', value: '4321' },
    ])
  })
})

describe('credential names', () => {
  it.each(['X-Key', 'subscription-key', 'api_key', 'Ocp-Apim-Subscription-Key', 'key', 'password'])('treats %s as a credential', name => {
    expect(isCredentialName(name)).toBe(true)
  })

  it.each(['keyboard', 'primaryKey', 'monkey', 'Accept', 'id'])('leaves %s alone', name => {
    expect(isCredentialName(name)).toBe(false)
  })

  it('redacts a header the assistant may not write', () => {
    expect(isSensitiveHeader('X-Key')).toBe(true)
    expect(sanitizer.sanitizeHeaders({ 'X-Key': 'abc123', Accept: 'text/plain' }))
      .toEqual({ 'X-Key': REDACTED, Accept: 'text/plain' })
  })

  it('redacts a query parameter the assistant may not write', () => {
    expect(sanitizer.sanitizeUrl('https://api.example.com/x?subscription-key=abc&page=2'))
      .toBe(`https://api.example.com/x?subscription-key=${encodeURIComponent(REDACTED)}&page=2`)
  })

  it('redacts a form field the assistant may not write', () => {
    const body = sanitizer.sanitizeBody('subscription-key=abc123&name=ada', 'application/x-www-form-urlencoded')
    expect(body).not.toContain('abc123')
    expect(body).toContain('name=ada')
  })

  it('keeps JSON fields named key, which are rarely secret', () => {
    expect(sanitizer.sanitizeJson({ key: 'sort-order', sort_key: 'name' })).toEqual({ key: 'sort-order', sort_key: 'name' })
  })
})
