/**
 * Saves and reads API keys through the system's real secure storage: DPAPI,
 * the Keychain or GNOME Keyring. It only runs with ORPHEUS_KEY_STORAGE=1,
 * which CI sets, because it adds an entry to the keychain of the machine.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bundle } from '../setup/bundle'

const enabled = process.env.ORPHEUS_KEY_STORAGE === '1'
const LAUNCH_TIMEOUT_MS = 60_000

/** CI's Linux has no desktop to tell Electron which keyring to use, and doesn't let it sandbox. */
const LINUX_SWITCHES = process.platform === 'linux' ? ['--no-sandbox', '--password-store=gnome-libsecret'] : []

describe.skipIf(!enabled)('API keys in the system\'s secure storage', () => {
  let folder: string
  let program: string
  let electron: string
  let userData: string

  beforeAll(async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'orpheus-key-storage-'))
    program = await bundle('src/tests/keyStorage/keyStorageMain.ts', folder, 'keyStorage.mjs')
    // In plain Node, the package is the path of its executable, downloaded when it's missing.
    electron = createRequire(import.meta.url)('electron') as string
  }, 5 * LAUNCH_TIMEOUT_MS)

  beforeEach(() => { userData = fs.mkdtempSync(path.join(folder, 'profile-')) })
  afterAll(() => { if (folder) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }) })

  /** Launches Electron for one step, and returns what the step answered. */
  async function launch(step: 'save' | 'save-as-before' | 'read'): Promise<unknown> {
    const result = path.join(folder, 'result.json')
    fs.rmSync(result, { force: true })
    const { ELECTRON_RUN_AS_NODE: _asNode, ...env } = process.env
    await promisify(execFile)(electron, [...LINUX_SWITCHES, program, step, userData, result], { env, timeout: LAUNCH_TIMEOUT_MS })
    return JSON.parse(fs.readFileSync(result, 'utf8'))
  }

  const secure = expect.objectContaining({ secure: true })

  it('reads a key after a restart', async () => {
    expect(await launch('save')).toMatchObject({ ok: true })
    expect(await launch('read')).toEqual({ capability: secure, key: 'key-from-this-version' })
  }, 3 * LAUNCH_TIMEOUT_MS)

  it('reads a key an earlier version saved', async () => {
    expect(await launch('save-as-before')).toEqual({ ok: true })
    expect(await launch('read')).toEqual({ capability: secure, key: 'key-from-before' })
  }, 3 * LAUNCH_TIMEOUT_MS)

  it('keeps the key itself out of the file', async () => {
    await launch('save')
    const stored = fs.readFileSync(path.join(userData, 'data', 'assistant-keys.json'), 'utf8')
    const bytes = Buffer.from(JSON.parse(stored).keys.anthropic, 'base64').toString('latin1')
    expect(stored + bytes).not.toContain('key-from-this-version')
  }, 2 * LAUNCH_TIMEOUT_MS)
})
