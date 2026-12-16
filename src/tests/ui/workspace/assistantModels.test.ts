import { describe, expect, it } from 'vitest'
import { IpcChannel } from '@shared/types/ipc'
import { DEFAULT_ASSISTANT_SETTINGS, normalizeSettings, type AssistantModelOption, AssistantSettings, IpcResult } from '@shared/assistant/assistantSettings'
import { AssistantModels } from '@/ui/workspace/assistantModels'

const tools = (id: string, extra: Partial<AssistantModelOption> = {}): AssistantModelOption => ({ id, supportsTools: true, ...extra })

/** A main process that keeps the settings and lists the given models. */
function setup(saved: Partial<AssistantSettings>, listing: IpcResult<AssistantModelOption[]>, distributions: string[] = []) {
  let settings = { provider: 'anthropic', models: { anthropic: '', openai: '', gemini: '', ollama: '' }, ...saved } as AssistantSettings
  const calls: string[] = []
  const models = new AssistantModels({
    invoke: async (channel, ...args) => {
      calls.push(channel)
      if (channel === IpcChannel.ASSISTANT_GET_SETTINGS) return settings
      if (channel === IpcChannel.ASSISTANT_LIST_MODELS) return listing
      if (channel === IpcChannel.ASSISTANT_SAVE_SETTINGS) {
        settings = args[0] as AssistantSettings
        return { ok: true, value: settings }
      }
      if (channel === IpcChannel.ASSISTANT_WSL_DISTRIBUTIONS) return distributions
      return undefined
    }
  })
  return { models, calls, saved: () => settings }
}

describe('AssistantModels', () => {
  it('loads the settings and the models once', async () => {
    const { models, calls } = setup({ models: { anthropic: 'claude-haiku-4-5' } as AssistantSettings['models'] }, { ok: true, value: [tools('claude-haiku-4-5')] })
    await Promise.all([models.initialize(), models.initialize()])
    expect(calls.filter(c => c === IpcChannel.ASSISTANT_LIST_MODELS)).toHaveLength(1)
    expect(models.current).toBe('claude-haiku-4-5')
    expect(models.currentInfo?.id).toBe('claude-haiku-4-5')
  })

  it('keeps a saved alias the provider lists by its dated id', async () => {
    const { models, calls } = setup({ models: { anthropic: 'claude-haiku-4-5' } as AssistantSettings['models'] }, { ok: true, value: [tools('claude-haiku-4-5-20251001')] })
    await models.initialize()
    expect(calls).not.toContain(IpcChannel.ASSISTANT_SAVE_SETTINGS)
  })

  it('moves off a model that is gone, to the cheapest one', async () => {
    const listing = [tools('claude-opus-5-5', { price: { input: 4, output: 20 } }), tools('claude-haiku-4-5', { price: { input: 1, output: 5 } })]
    const { models, saved } = setup({ models: { anthropic: 'claude-retired' } as AssistantSettings['models'] }, { ok: true, value: listing })
    await models.initialize()
    expect(saved().models.anthropic).toBe('claude-haiku-4-5')
    expect(models.current).toBe('claude-haiku-4-5')
  })

  it('shows why the models could not be listed', async () => {
    const { models } = setup({}, { ok: false, error: 'Add an API key.' })
    await models.initialize()
    expect(models.error).toBe('Add an API key.')
    expect(models.models).toEqual([])
    expect(models.loading).toBe(false)
  })

  it('switches provider and lists its models', async () => {
    const { models, saved, calls } = setup({ provider: 'ollama', models: { ollama: 'llama3' } as AssistantSettings['models'] }, { ok: true, value: [tools('llama3')] })
    await models.initialize()
    await models.selectProvider('anthropic')
    expect(saved().provider).toBe('anthropic')
    expect(calls.filter(c => c === IpcChannel.ASSISTANT_LIST_MODELS)).toHaveLength(2)

    const before = calls.length
    await models.selectProvider('anthropic')
    expect(calls).toHaveLength(before)
  })

  it('tells where a CLI runs only when there is a choice', async () => {
    const settings = normalizeSettings({ provider: 'codex' })
    const inWsl = normalizeSettings({ provider: 'codex', cli: { codex: { wsl: { distro: 'Ubuntu' } } } })

    const mac = setup(settings, { ok: true, value: [] }).models
    await mac.initialize()
    expect(mac.placeOf('codex')).toBeUndefined()

    const windows = setup(settings, { ok: true, value: [] }, ['Ubuntu']).models
    await windows.initialize()
    expect(windows.placeOf('codex')).toBe('')
    expect(windows.placeOf('ollama')).toBeUndefined()

    const wsl = setup(inWsl, { ok: true, value: [] }, ['Ubuntu']).models
    await wsl.initialize()
    expect(wsl.placeOf('codex')).toBe('Ubuntu')
  })

  it('tells when the CLI in use moves, and only then', async () => {
    const here = { ...DEFAULT_ASSISTANT_SETTINGS, provider: 'codex' as const }
    const location = { path: '', wsl: { distro: 'Ubuntu', path: '' } }
    const { models } = setup(here, { ok: true, value: [] }, ['Ubuntu'])
    await models.initialize()
    expect(models.isMovedBy(here)).toBe(false)
    expect(models.isMovedBy({ ...here, cli: { ...here.cli, copilot: location } })).toBe(false)
    expect(models.isMovedBy({ ...here, cli: { ...here.cli, codex: location } })).toBe(true)
  })

  it('saves the chosen model for the current provider', async () => {
    const { models, saved } = setup({}, { ok: true, value: [] })
    await models.initialize()
    await models.selectModel('claude-sonnet-5-5')
    expect(saved().models.anthropic).toBe('claude-sonnet-5-5')
  })
})
