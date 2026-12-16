import { describe, expect, it, vi } from 'vitest'
import { cliPlaces, nextCliStep, waitUntilReady } from '@/ui/assistant/cliSetup'
import { cliCommandLine } from '@shared/assistant/assistantSettings'

const ready = { provider: 'claude-code', installed: true, path: 'claude', version: '9.9.9', supported: true, signedIn: true } as const

describe('nextCliStep', () => {
  it('asks for nothing when the CLI is ready, or not checked yet', () => {
    expect(nextCliStep('claude-code', ready)).toBeUndefined()
    expect(nextCliStep('claude-code', undefined)).toBeUndefined()
  })

  it('asks to install, with no terminal step: installing is up to the user', () => {
    expect(nextCliStep('claude-code', { provider: 'claude-code', installed: false, error: 'not found' }))
      .toEqual({ key: 'assistant.cliSetup.notInstalled' })
  })

  it('says where the step is, for a CLI in WSL', () => {
    expect(nextCliStep('codex', { provider: 'codex', distro: 'Ubuntu', installed: false, error: 'not found' }))
      .toEqual({ key: 'assistant.cliSetup.notInstalledWsl', distro: 'Ubuntu' })
    expect(nextCliStep('codex', { ...ready, provider: 'codex', distro: 'Ubuntu', signedIn: false }))
      .toEqual({ key: 'assistant.cliSetup.notSignedIn', action: 'signIn', command: 'codex login', distro: 'Ubuntu' })
  })

  it('asks to update before signing in', () => {
    expect(nextCliStep('claude-code', { ...ready, supported: false, signedIn: false }))
      .toEqual({ key: 'assistant.cliSetup.updateNeeded', action: 'update', command: 'claude update' })
  })

  it('asks to sign in, with the command to type', () => {
    expect(nextCliStep('claude-code', { ...ready, signedIn: false }))
      .toEqual({ key: 'assistant.cliSetup.notSignedIn', action: 'signIn', command: 'claude auth login' })
    expect(cliCommandLine('claude-code', 'signIn')).toBe('claude auth login')
  })
})

describe('cliPlaces', () => {
  it('offers this computer and each distribution, keeping a removed one in use', () => {
    expect(cliPlaces('', ['Ubuntu'])).toEqual(['', 'Ubuntu'])
    expect(cliPlaces('Gone', ['Ubuntu'])).toEqual(['', 'Ubuntu', 'Gone'])
  })

  it('offers none without WSL', () => {
    expect(cliPlaces('', [])).toEqual([])
  })
})

describe('waitUntilReady', () => {
  it('checks every few seconds until ready', async () => {
    vi.useFakeTimers()
    try {
      let checks = 0
      const wait = waitUntilReady(async () => ++checks === 3)
      await vi.advanceTimersByTimeAsync(9_000)
      expect(await wait.done).toBe(true)
      expect(checks).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops when asked, and gives up after a while', async () => {
    vi.useFakeTimers()
    try {
      const stopped = waitUntilReady(async () => false)
      stopped.stop()
      await vi.advanceTimersByTimeAsync(3_000)
      expect(await stopped.done).toBe(false)

      const failing = waitUntilReady(async () => { throw new Error('IPC gone') })
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 3_000)
      expect(await failing.done).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
