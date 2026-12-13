import { describe, expect, it } from 'vitest'
import { CookieJar } from '@shared/api/cookieJar'

function store(url: string, domain?: string) {
  const jar = new CookieJar()
  jar.storeFromResponse(url, [{ name: 'sid', value: 'v', domain, httpOnly: false, secure: false }])
  return jar
}

const names = (jar: CookieJar, url: string) => jar.cookiesFor(url).map(cookie => cookie.name)

describe('a cookie Domain', () => {
  it.each(['com', '.com', 'co.uk', 'github.io'])('rejects the public suffix %s', domain => {
    const host = domain.endsWith('com') ? 'attacker.com' : domain === 'co.uk' ? 'attacker.co.uk' : 'attacker.github.io'
    const jar = store(`https://${host}/`, domain)
    expect(jar.all()).toEqual([])
  })

  it('keeps a cookie for the site itself and its subdomains', () => {
    const jar = store('https://api.example.co.uk/', 'example.co.uk')
    expect(names(jar, 'https://www.example.co.uk/')).toEqual(['sid'])
    expect(names(jar, 'https://victim.co.uk/')).toEqual([])
  })

  it('makes a public suffix that is the host itself host-only', () => {
    const jar = store('http://localhost:3000/', 'localhost')
    expect(jar.all()[0]).toMatchObject({ domain: 'localhost', hostOnly: true })
    expect(names(jar, 'http://localhost:3000/')).toEqual(['sid'])
  })

  it('still rejects a domain the host is not under', () => {
    expect(store('https://attacker.com/', 'victim.com').all()).toEqual([])
  })
})
