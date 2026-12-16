import { describe, expect, it } from 'vitest'
import { KeyStore, type KeyCipher, type KeyFile } from '@/backend/assistant/keyStore'

const KEY = 'sk-test-0123456789abcdefWXYZ'

/** A reversible stand-in for safeStorage, with switches for each failure mode. */
function fakeCipher(options: { available?: boolean; backend?: string; brokenDecrypt?: boolean; outdated?: boolean } = {}) {
  const state = { plainTextAllowed: false }
  const cipher: KeyCipher = {
    isAvailable: async () => options.available ?? true,
    linuxBackend: () => options.backend,
    encrypt: async plain => Buffer.from(`enc:${[...plain].reverse().join('')}`),
    decrypt: async buffer => {
      if (options.brokenDecrypt) throw new Error('Error while decrypting the ciphertext provided to safeStorage.')
      return { text: [...buffer.toString().slice(4)].reverse().join(''), outdated: options.outdated ?? false }
    },
    allowPlainText: () => { state.plainTextAllowed = true },
  }
  return { cipher, state }
}

function memoryFile(initial: string | null = null): KeyFile & { text: string | null } {
  const file = { text: initial, read: () => file.text, write: (t: string) => { file.text = t } }
  return file
}

describe('KeyStore', () => {
  it('stores only ciphertext, and decrypts it for the main process', async () => {
    const file = memoryFile()
    const store = new KeyStore(fakeCipher().cipher, file, {})

    expect(await store.save('anthropic', `  ${KEY}\n`)).toMatchObject({ ok: true })
    expect(file.text).not.toContain(KEY)
    expect(await store.getKey('anthropic')).toBe(KEY)
  })

  it('reports status with a hint, never the key', async () => {
    const store = new KeyStore(fakeCipher().cipher, memoryFile(), {})
    await store.save('openai', KEY)

    const status = await store.status('openai')
    expect(status).toEqual({ provider: 'openai', source: 'stored', hint: 'WXYZ' })
    expect(JSON.stringify(status)).not.toContain(KEY.slice(0, -4))
  })

  it('falls back to the provider\'s environment variable, and says which', async () => {
    const store = new KeyStore(fakeCipher().cipher, memoryFile(), { GOOGLE_API_KEY: KEY })
    expect(await store.getKey('gemini')).toBe(KEY)
    expect(await store.status('gemini')).toEqual({
      provider: 'gemini', source: 'environment', hint: 'WXYZ', environmentVariable: 'GOOGLE_API_KEY',
    })
    expect(await store.status('anthropic')).toEqual({ provider: 'anthropic', source: 'none' })
  })

  it('prefers a stored key to the environment, and restores the environment key on removal', async () => {
    const store = new KeyStore(fakeCipher().cipher, memoryFile(), { ANTHROPIC_API_KEY: 'env-key-1234567890' })
    await store.save('anthropic', KEY)
    expect(await store.getKey('anthropic')).toBe(KEY)

    expect(await store.remove('anthropic')).toMatchObject({ source: 'environment', environmentVariable: 'ANTHROPIC_API_KEY' })
    expect(await store.getKey('anthropic')).toBe('env-key-1234567890')
  })

  it('flags a stored key the OS can no longer decrypt, instead of failing', async () => {
    const file = memoryFile()
    await new KeyStore(fakeCipher().cipher, file, {}).save('openai', KEY)

    const broken = new KeyStore(fakeCipher({ brokenDecrypt: true }).cipher, file, {})
    expect(await broken.getKey('openai')).toBeUndefined()
    expect(await broken.status('openai')).toEqual({ provider: 'openai', source: 'none', needsReentry: true })
  })

  it('encrypts a key again when the system has a newer one', async () => {
    const file = memoryFile(JSON.stringify({ version: 1, keys: { openai: Buffer.from(`old:${[...KEY].reverse().join('')}`).toString('base64') } }))
    const store = new KeyStore(fakeCipher({ outdated: true }).cipher, file, {})
    expect(await store.getKey('openai')).toBe(KEY)
    expect(Buffer.from(JSON.parse(file.text!).keys.openai, 'base64').toString()).toMatch(/^enc:/)
  })

  it('does not bring back a key removed while it was being encrypted again', async () => {
    const file = memoryFile()
    const { cipher } = fakeCipher({ outdated: true })
    const store = new KeyStore(cipher, file, {})
    await store.save('openai', KEY)
    const encrypt = cipher.encrypt
    cipher.encrypt = async plain => {
      file.text = JSON.stringify({ version: 1, keys: {} })
      return encrypt(plain)
    }
    await store.getKey('openai')
    expect(JSON.parse(file.text!).keys).toEqual({})
  })

  it('uses the environment key when the stored one cannot be decrypted, still flagging it', async () => {
    const file = memoryFile()
    await new KeyStore(fakeCipher().cipher, file, {}).save('openai', KEY)

    const broken = new KeyStore(fakeCipher({ brokenDecrypt: true }).cipher, file, { OPENAI_API_KEY: 'env-key-1234567890' })
    expect(await broken.getKey('openai')).toBe('env-key-1234567890')
    expect(await broken.status('openai')).toMatchObject({ source: 'environment', needsReentry: true })
  })

  describe('on Linux without a secret store', () => {
    it('refuses to save and explains why', async () => {
      const { cipher, state } = fakeCipher({ backend: 'basic_text' })
      const file = memoryFile()
      const result = await new KeyStore(cipher, file, {}).save('anthropic', KEY)

      expect(result).toMatchObject({ ok: false, insecureStorage: true, error: expect.stringMatching(/Keyring|KWallet/) })
      expect(file.text).toBeNull()
      expect(state.plainTextAllowed).toBe(false)
    })

    it('saves only when the user accepts plain-text storage, and marks the key insecure', async () => {
      const { cipher, state } = fakeCipher({ backend: 'basic_text' })
      const store = new KeyStore(cipher, memoryFile(), {})

      expect(await store.save('anthropic', KEY, { allowInsecure: true })).toMatchObject({ ok: true, status: { insecure: true } })
      expect(state.plainTextAllowed).toBe(true)
    })

    it('treats KWallet and libsecret as secure', async () => {
      for (const backend of ['gnome_libsecret', 'kwallet5', 'kwallet6']) {
        expect(await new KeyStore(fakeCipher({ backend }).cipher, memoryFile(), {}).capability()).toEqual({ secure: true, backend })
      }
    })
  })

  it('refuses when encryption is unavailable at all', async () => {
    const result = await new KeyStore(fakeCipher({ available: false }).cipher, memoryFile(), {}).save('openai', KEY)
    expect(result).toMatchObject({ ok: false, insecureStorage: true })
  })

  it.each([
    ['', /empty/],
    ['   ', /empty/],
    ['sk-abc def', /spaces/],
    ['x'.repeat(2000), /too long/],
  ])('rejects an invalid key %#', async (key, error) => {
    expect(await new KeyStore(fakeCipher().cipher, memoryFile(), {}).save('openai', key))
      .toMatchObject({ ok: false, error: expect.stringMatching(error) })
  })

  it('treats a corrupt key file as empty rather than crashing', async () => {
    const store = new KeyStore(fakeCipher().cipher, memoryFile('{not json'), {})
    expect(await store.status('openai')).toEqual({ provider: 'openai', source: 'none' })
    expect(await store.save('openai', KEY)).toMatchObject({ ok: true })
  })

  it('gives no hint for a key too short to hint at safely', async () => {
    const store = new KeyStore(fakeCipher().cipher, memoryFile(), {})
    await store.save('openai', 'short-key1')
    expect(await store.status('openai')).toEqual({ provider: 'openai', source: 'stored' })
  })
})
