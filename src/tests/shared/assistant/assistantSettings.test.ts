import { describe, expect, it } from 'vitest'
import { normalizeSettings, selectedModel } from '@shared/assistant/assistantSettings'

describe('normalizeSettings', () => {
  it('carries the single Ollama model of older settings files over', () => {
    const settings = normalizeSettings({ provider: 'ollama', model: 'qwen3:4b', approvalMode: 'ask' })
    expect(settings.models.ollama).toBe('qwen3:4b')
    expect(selectedModel(settings)).toBe('qwen3:4b')
  })

  it('keeps a model per provider, and selects the current provider\'s', () => {
    const settings = normalizeSettings({
      provider: 'anthropic',
      models: { ollama: 'qwen3:4b', anthropic: 'claude-opus-5-5', openai: '', gemini: 'gemini-3.8-flash' },
    })
    expect(selectedModel(settings)).toBe('claude-opus-5-5')
    expect(settings.models.gemini).toBe('gemini-3.8-flash')
  })

  it('reads CLI locations saved before WSL was supported', () => {
    const settings = normalizeSettings({ cli: { codex: { path: ' C:\\codex.exe ' } } })
    expect(settings.cli.codex).toEqual({ path: 'C:\\codex.exe', wsl: { distro: '', path: '' } })
  })

  it('falls back to safe defaults for unknown or malformed values', () => {
    const settings = normalizeSettings({ provider: 'skynet', approvalMode: 'whatever', external: { enabled: 'yes', port: 80 } })
    expect(settings.provider).toBe('ollama')
    expect(settings.approvalMode).toBe('ask')
    expect(settings.external).toEqual({ enabled: false, port: 47319 })
  })
})
