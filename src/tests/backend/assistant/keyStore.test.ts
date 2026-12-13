import { describe, expect, it } from 'vitest'
import { KeyStore, type KeyCipher, type KeyFile } from '@/backend/assistant/keyStore'

const KEY = 'sk-test-0123456789abcdefWXYZ'

/** A reversible stand-in for safeStorage, with switches for each failure mode. */
function fakeCipher(options: { available?: boolean; backend?: string; brokenDecrypt?: boolean } = {}) {
  const state = { plainTextAllowed: false }
  const cipher: KeyCipher = {
    isAvailable: () => options.available ?? true,
    linuxBackend: () => options.backend,
    encrypt: plain => Buffer.from(`enc:${[...plain].reverse().join('')}`),
    decrypt: buffer => {
      if (options.brokenDecrypt) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.')
      return [...buffer.toString().slice(4)].reverse().join('')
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
  it('stores only ciphertext, and decrypts it for the main process', () => {
    const file = memoryFile()
    const store = new KeyStore(fakeCipher().cipher, file, {})

    expect(store.save('anthropic', `  ${KEY}\n`)).toMatchObject({ ok: true })
    expect(file.text).not.toContain(KEY)
    expect(store.getKey('anthropic')).toBe(KEY)
  })

  it('reports status with a hint, never the key', () => {
    const store = new KeyStore(fakeCipher().cipher, memoryFile(), {})
    store.save('openai', KEY)

    const status = store.status('openai')
    expect(status).toEqual({ provider: 'openai', source: 'stored', hint: 'WXYZ' })
    expect(JSON.stringify(status)).not.toContain(KEY.slice(0, -4))
  })

  it('falls back to the provider\'s environment variable, and says which', () => {
    const store = new KeyStore(fakeCipher().cipher, memoryFile(), { GOOGLE_API_KEY: KEY })
    expect(store.getKey('gemini')).toBe(KEY)
    expect(store.status('gemini')).toEqual({
      provider: 'gemini', source: 'environment', hint: 'WXYZ', environmentVariable: 'GOOGLE_API_KEY',
    })
    expect(store.status('anthropic')).toEqual({ provider: 'anthropic', source: 'none' })
  })

  it('prefers a stored key to the environment, and restores the environment key on removal', () => {
    const store = new KeyStore(fakeCipher().cipher, memoryFile(), { ANTHROPIC_API_KEY: 'env-key-1234567890' })
    store.save('anthropic', KEY)
    expect(store.getKey('anthropic')).toBe(KEY)

    expect(store.remove('anthropic')).toMatchObject({ source: 'environment', environmentVariable: 'ANTHROPIC_API_KEY' })
    expect(store.getKey('anthropic')).toBe('env-key-1234567890')
  })

  it('flags a stored key the OS can no longer decrypt, instead of failing', () => {
    const file = memoryFile()
    new KeyStore(fakeCipher().cipher, file, {}).save('openai', KEY)

    const broken = new KeyStore(fakeCipher({ brokenDecrypt: true }).cipher, file, {})
    expect(broken.getKey('openai')).toBeUndefined()
    expect(broken.status('openai')).toEqual({ provider: 'openai', source: 'none', needsReentry: true })
  })

  it('uses the environment key when the stored one cannot be decrypted, still flagging it', () => {
    const file = memoryFile()
    new KeyStore(fakeCipher().cipher, file, {}).save('openai', KEY)

    const broken = new KeyStore(fakeCipher({ brokenDecrypt: true }).cipher, file, { OPENAI_API_KEY: 'env-key-1234567890' })
    expect(broken.getKey('openai')).toBe('env-key-1234567890')
    expect(broken.status('openai')).toMatchObject({ source: 'environment', needsReentry: true })
  })

  describe('on Linux without a secret store', () => {
    it('refuses to save and explains why', () => {
      const { cipher, state } = fakeCipher({ backend: 'basic_text' })
      const file = memoryFile()
      const result = new KeyStore(cipher, file, {}).save('anthropic', KEY)

      expect(result).toMatchObject({ ok: false, insecureStorage: true, error: expect.stringMatching(/Keyring|KWallet/) })
      expect(file.text).toBeNull()
      expect(state.plainTextAllowed).toBe(false)
    })

    it('saves only when the user accepts plain-text storage, and marks the key insecure', () => {
      const { cipher, state } = fakeCipher({ backend: 'basic_text' })
      const store = new KeyStore(cipher, memoryFile(), {})

      expect(store.save('anthropic', KEY, { allowInsecure: true })).toMatchObject({ ok: true, status: { insecure: true } })
      expect(state.plainTextAllowed).toBe(true)
    })

    it('treats KWallet and libsecret as secure', () => {
      for (const backend of ['gnome_libsecret', 'kwallet5', 'kwallet6']) {
        expect(new KeyStore(fakeCipher({ backend }).cipher, memoryFile(), {}).capability()).toEqual({ secure: true, backend })
      }
    })
  })

  it('refuses when encryption is unavailable at all', () => {
    const result = new KeyStore(fakeCipher({ available: false }).cipher, memoryFile(), {}).save('openai', KEY)
    expect(result).toMatchObject({ ok: false, insecureStorage: true })
  })

  it.each([
    ['', /empty/],
    ['   ', /empty/],
    ['sk-abc def', /spaces/],
    ['x'.repeat(2000), /too long/],
  ])('rejects an invalid key %#', (key, error) => {
    expect(new KeyStore(fakeCipher().cipher, memoryFile(), {}).save('openai', key))
      .toMatchObject({ ok: false, error: expect.stringMatching(error) })
  })

  it('treats a corrupt key file as empty rather than crashing', () => {
    const store = new KeyStore(fakeCipher().cipher, memoryFile('{not json'), {})
    expect(store.status('openai')).toEqual({ provider: 'openai', source: 'none' })
    expect(store.save('openai', KEY)).toMatchObject({ ok: true })
  })

  it('gives no hint for a key too short to hint at safely', () => {
    const store = new KeyStore(fakeCipher().cipher, memoryFile(), {})
    store.save('openai', 'short-key1')
    expect(store.status('openai')).toEqual({ provider: 'openai', source: 'stored' })
  })
})
