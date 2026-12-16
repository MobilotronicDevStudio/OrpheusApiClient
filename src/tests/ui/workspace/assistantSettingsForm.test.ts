/**
 * The assistant settings form's external endpoint: it applies as soon as it's
 * switched, on its own, while every other edit still waits for Save. The main
 * process is faked: it keeps the saved settings and runs the endpoint while
 * they turn it on.
 */
import { describe, expect, it } from 'vitest'
import { AssistantSettingsForm } from '@/ui/workspace/assistantSettingsForm'
import { IpcChannel } from '@shared/types/ipc'
import { DEFAULT_ASSISTANT_SETTINGS, normalizeSettings, type AssistantSettings, type ExternalEndpointStatus } from '@shared/assistant/assistantSettings'

function setup(fail?: string, statuses: () => unknown = () => []) {
  const main = { settings: normalizeSettings(DEFAULT_ASSISTANT_SETTINGS), saves: [] as AssistantSettings[] }
  const status = (): ExternalEndpointStatus => {
    const { enabled, port } = main.settings.external
    return enabled
      ? { enabled, running: true, url: `http://127.0.0.1:${port}/mcp`, claudeCommand: `claude mcp add orpheus ${port}`, tokenPersisted: true }
      : { enabled, running: false, tokenPersisted: true }
  }
  const invoke = async (channel: IpcChannel, ...args: unknown[]): Promise<unknown> => {
    switch (channel) {
      case IpcChannel.ASSISTANT_SAVE_SETTINGS: {
        if (fail) return { ok: false, error: fail }
        main.settings = normalizeSettings(args[0])
        main.saves.push(main.settings)
        return { ok: true, value: main.settings }
      }
      case IpcChannel.ASSISTANT_EXTERNAL_STATUS: return status()
      case IpcChannel.ASSISTANT_KEY_STATUS: return { keys: [] }
      case IpcChannel.ASSISTANT_PROVIDER_STATUS: return statuses()
      case IpcChannel.ASSISTANT_WSL_DISTRIBUTIONS: return ['Ubuntu']
      default: throw new Error(`Unexpected channel ${channel}`)
    }
  }
  const form = new AssistantSettingsForm({ invoke })
  return { form, main, open: () => form.open(main.settings) }
}

describe('AssistantSettingsForm endpoint', () => {
  it('starts the endpoint as soon as it is switched on, and shows its command', async () => {
    const { form, main, open } = setup()
    await open()
    expect(form.external?.running).toBe(false)

    form.draft!.external.enabled = true
    const result = await form.applyEndpoint()

    expect(result?.ok).toBe(true)
    expect(main.settings.external.enabled).toBe(true)
    expect(form.external?.running).toBe(true)
    expect(form.external?.claudeCommand).toContain('claude mcp add')
  })

  it('saves only the endpoint, leaving other edits for Save', async () => {
    const { form, main, open } = setup()
    await open()
    form.draft!.approvalMode = 'allowAll'
    form.draft!.provider = 'anthropic'

    form.draft!.external.enabled = true
    await form.applyEndpoint()

    expect(main.settings.approvalMode).toBe('ask')
    expect(main.settings.provider).toBe('ollama')
    expect(form.draft!.approvalMode).toBe('allowAll')
    expect(form.draft!.provider).toBe('anthropic')

    await form.save()
    expect(main.settings.approvalMode).toBe('allowAll')
    expect(main.settings.external.enabled).toBe(true)
  })

  it('stops the endpoint when it is switched off', async () => {
    const { form, open } = setup()
    await open()
    form.draft!.external.enabled = true
    await form.applyEndpoint()

    form.draft!.external.enabled = false
    await form.applyEndpoint()

    expect(form.external?.running).toBe(false)
    expect(form.external?.claudeCommand).toBeUndefined()
  })

  it('applies a new port, and saves nothing when the endpoint is unchanged', async () => {
    const { form, main, open } = setup()
    await open()
    expect(await form.applyEndpoint()).toBeNull()
    expect(main.saves).toHaveLength(0)

    form.draft!.external.enabled = true
    form.draft!.external.port = 50_000
    await form.applyEndpoint()

    expect(form.external?.url).toBe('http://127.0.0.1:50000/mcp')
  })

  it('ends in the last state when switched quickly, one save at a time', async () => {
    const { form, main, open } = setup()
    await open()

    form.draft!.external.enabled = true
    const on = form.applyEndpoint()
    await Promise.resolve()
    form.draft!.external.enabled = false
    const off = form.applyEndpoint()
    form.draft!.external.enabled = true
    const onAgain = form.applyEndpoint()
    await Promise.all([on, off, onAgain])

    expect(main.saves.map(s => s.external.enabled)).toEqual([true])
    expect(main.settings.external.enabled).toBe(true)
    expect(form.external?.running).toBe(true)
  })

  it('reports a failed save and keeps the endpoint as it was', async () => {
    const { form, main, open } = setup('Disk full')
    await open()

    form.draft!.external.enabled = true
    const result = await form.applyEndpoint()

    expect(result).toEqual({ ok: false, error: 'Disk full' })
    expect(main.settings.external.enabled).toBe(false)
    expect(form.external?.running).toBe(false)
  })
})

describe('AssistantSettingsForm CLI place', () => {
  it('moves a CLI to WSL and checks it at once, leaving other edits for Save', async () => {
    const { form, main, open } = setup()
    await open()
    expect(form.distributions).toEqual(['Ubuntu'])
    form.select('codex')
    form.draft!.approvalMode = 'allowAll'

    const result = await form.runCliIn('Ubuntu')

    expect(result?.ok).toBe(true)
    expect(main.settings.cli.codex.wsl.distro).toBe('Ubuntu')
    expect(main.settings.approvalMode).toBe('ask')
    expect(form.draft!.approvalMode).toBe('allowAll')
  })

  it('keeps a path for each place', async () => {
    const { form, main, open } = setup()
    await open()
    form.select('codex')
    form.cliPath = 'C:\\codex.exe'
    await form.runCliIn('Ubuntu')
    expect(form.cliPath).toBe('')
    form.cliPath = '/usr/bin/codex'
    await form.runCliIn('')

    expect(form.cliPath).toBe('C:\\codex.exe')
    expect(main.settings.cli.codex).toEqual({ path: 'C:\\codex.exe', wsl: { distro: '', path: '/usr/bin/codex' } })
  })

  it('ignores a slow check that ends after a later one', async () => {
    const answers: ((statuses: unknown) => void)[] = []
    const { form } = setup(undefined, () => new Promise(resolve => answers.push(resolve)))
    const slow = form.refreshStatuses()
    const fast = form.refreshStatuses()
    const status = (running: boolean) => [{ provider: 'ollama', kind: 'local', running }]
    answers[1](status(true))
    await fast
    expect(form.checking).toBe(false)
    answers[0](status(false))
    await slow

    expect(form.statusOf('ollama')).toMatchObject({ running: true })
  })
})
