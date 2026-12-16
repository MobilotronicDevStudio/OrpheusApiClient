/** The external endpoint and its token, when secure storage takes its time. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { EndpointToken } from '@/backend/assistant/endpointToken'
import { ExternalEndpoint } from '@/backend/assistant/externalEndpoint'
import { DataFile } from '@/backend/storage/dataFile'
import { DataFolder } from '@/backend/storage/dataFolder'
import { normalizeSettings } from '@shared/assistant/assistantSettings'

let folder = ''
let endpoint: ExternalEndpoint | undefined

/** Reversible encryption that answers late, as a keychain prompt does. */
function slowCipher(options: { secure?: boolean; outdated?: boolean } = {}) {
  const later = <T>(value: T) => new Promise<T>(resolve => setTimeout(() => resolve(value), 20))
  return {
    isAvailable: () => later(true),
    isSecure: () => later(options.secure ?? true),
    linuxBackend: () => undefined,
    encrypt: (plain: string) => later(Buffer.from(`enc:${plain}`)),
    decrypt: (encrypted: Buffer) => later({ text: encrypted.toString().slice(4), outdated: options.outdated ?? false }),
    allowPlainText: () => {},
  }
}

const tokenFile = () => new DataFile(new DataFolder(folder), 'token.json')
const storedToken = () => Buffer.from(JSON.parse(tokenFile().read()!).token, 'base64').toString()
const settings = (enabled: boolean, port = 47_931) => normalizeSettings({ external: { enabled, port } })

beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'orpheus-endpoint-')) })
afterEach(async () => {
  await endpoint?.stop()
  endpoint = undefined
  fs.rmSync(folder, { recursive: true, force: true })
})

describe('EndpointToken', () => {
  it('issues one token when asked twice at once, and keeps it across restarts', async () => {
    const token = new EndpointToken(slowCipher(), tokenFile())
    const [first, second] = await Promise.all([token.current(), token.current()])
    expect(second).toBe(first)
    expect(token.persisted).toBe(true)
    expect(await new EndpointToken(slowCipher(), tokenFile()).current()).toBe(first)
  })

  it('stays in memory without secure storage', async () => {
    const token = new EndpointToken(slowCipher({ secure: false }), tokenFile())
    expect(await token.current()).toBe(await token.current())
    expect(token.persisted).toBe(false)
    expect(tokenFile().read()).toBeNull()
  })

  it('encrypts the token again when the system has a newer key', async () => {
    tokenFile().write(JSON.stringify({ token: Buffer.from('old:my-token').toString('base64') }))
    expect(await new EndpointToken(slowCipher({ outdated: true }), tokenFile()).current()).toBe('my-token')
    expect(storedToken()).toBe('enc:my-token')
  })

  it('tries again after a failure', async () => {
    const cipher = slowCipher()
    const { encrypt } = cipher
    cipher.encrypt = () => Promise.reject(new Error('locked'))
    const token = new EndpointToken(cipher, tokenFile())
    await expect(token.current()).rejects.toThrow('locked')
    cipher.encrypt = encrypt
    expect(await token.current()).toBe(storedToken().slice(4))
  })
})

describe('ExternalEndpoint', () => {
  const create = () => new ExternalEndpoint(
    new EndpointToken(slowCipher(), tokenFile()),
    () => new McpServer({ name: 'test', version: '1' }),
  )

  it('starts once when settings are opened while it is still starting', async () => {
    endpoint = create()
    await Promise.all([endpoint.apply(settings(true)), endpoint.apply(settings(true))])
    expect(await endpoint.status(settings(true))).toMatchObject({ running: true })
    expect((await endpoint.status(settings(true))).error).toBeUndefined()
  })

  it('ends up off when turned off while it is still starting', async () => {
    endpoint = create()
    await Promise.all([endpoint.apply(settings(true)), endpoint.apply(settings(false))])
    expect(await endpoint.status(settings(false))).toMatchObject({ running: false })
  })

  it('shows the new token after replacing it', async () => {
    endpoint = create()
    await endpoint.apply(settings(true))
    const before = (await endpoint.status(settings(true))).claudeCommand
    await endpoint.regenerateToken(settings(true))
    const after = await endpoint.status(settings(true))
    expect(after.running).toBe(true)
    expect(after.claudeCommand).not.toBe(before)
    expect(after.claudeCommand).toContain(storedToken().slice(4))
  })
})
