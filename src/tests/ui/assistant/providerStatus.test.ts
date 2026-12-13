import { describe, expect, it } from 'vitest'
import { summarizeProvider } from '@/ui/assistant/providerStatus'

describe('summarizeProvider', () => {
  it('walks a CLI through install, update and sign-in before calling it ready', () => {
    const cli = { provider: 'claude-code', installed: true, path: 'c', version: '1', supported: true, signedIn: true } as const
    expect(summarizeProvider({ provider: 'claude-code', kind: 'cli', cli: { provider: 'claude-code', installed: false, error: 'x' } }))
      .toEqual({ ready: false, key: 'assistant.status.notInstalled' })
    expect(summarizeProvider({ provider: 'claude-code', kind: 'cli', cli: { ...cli, supported: false } }).key).toBe('assistant.status.updateNeeded')
    expect(summarizeProvider({ provider: 'claude-code', kind: 'cli', cli: { ...cli, signedIn: false } }).key).toBe('assistant.status.notSignedIn')
    expect(summarizeProvider({ provider: 'claude-code', kind: 'cli', cli: { ...cli, plan: 'pro' } }))
      .toEqual({ ready: true, key: 'assistant.status.readyPlan', params: { plan: 'Pro' } })
  })

  it('calls a keyed provider ready with a stored or environment key only', () => {
    expect(summarizeProvider({ provider: 'openai', kind: 'key', key: { provider: 'openai', source: 'environment' } }).ready).toBe(true)
    expect(summarizeProvider({ provider: 'openai', kind: 'key', key: { provider: 'openai', source: 'none', needsReentry: true } }))
      .toEqual({ ready: false, key: 'assistant.status.keyUnreadable' })
    expect(summarizeProvider({ provider: 'openai', kind: 'key', key: { provider: 'openai', source: 'none' } }).key).toBe('assistant.status.needsKey')
  })

  it('says it is still checking before a status arrives', () => {
    expect(summarizeProvider(undefined)).toEqual({ ready: false, key: 'assistant.status.checking' })
  })
})
