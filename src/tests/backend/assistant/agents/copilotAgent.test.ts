import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RunningConversations } from '@/backend/assistant/agents/runningConversations'
import { CopilotAgent } from '@/backend/assistant/agents/copilotAgent'
import type { CopilotConversation } from '@/backend/assistant/agents/copilotConversation'
import { LocalCliHost } from '@/backend/assistant/agents/localCliHost'
import { ChatSession } from '@/backend/assistant/chatSession'
import { fixtureServer } from '../__fixtures__/fixtureServer'
import type { AgentEvent } from '@shared/assistant/llm/chatProvider'

const fakeCopilot = fileURLToPath(new URL('../__fixtures__/fakeCopilot.mjs', import.meta.url))

let root: string
let log: string
const open: ChatSession[] = []
const conversations = new RunningConversations<CopilotConversation>()

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orpheus-copilot-')))
  log = path.join(root, 'calls.jsonl')
  writeFileSync(log, '')
  process.env.FAKE_COPILOT_LOG = log
  // Present in the app's environment, it must not reach the CLI.
  process.env.COPILOT_PROVIDER_BASE_URL = 'https://models.example.com'
})

afterEach(async () => {
  await Promise.all(open.splice(0).map(chat => chat.reset()))
  for (const name of ['FAKE_COPILOT_LOG', 'FAKE_COPILOT_SIGNED_OUT', 'COPILOT_PROVIDER_BASE_URL']) delete process.env[name]
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

type Entry = { kind: string; args?: string[]; hasProvider?: boolean; pluginDirOnly?: string; params?: Record<string, any>; result?: unknown }

function entries(kind: string): Entry[] {
  return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Entry).filter(e => e.kind === kind)
}

const servers = () => entries('launch').filter(e => e.args?.[0] === '--acp')

function agent(): CopilotAgent {
  return new CopilotAgent(new LocalCliHost({
    path: '', workDir: path.join(root, 'work'), launcher: { executable: process.execPath, prefixArgs: [fakeCopilot] },
  }), conversations)
}

function session(model = 'auto') {
  const events: AgentEvent[] = []
  const chat = new ChatSession({
    createServer: options => fixtureServer(options).server,
    // A new backend object every turn, as Orpheus may make: the conversation must carry on.
    provider: agent,
    model: () => model,
    emit: event => events.push(event),
  })
  open.push(chat)
  return { chat, events }
}

// Each test starts several processes, which can take a while on a busy machine.
describe('CopilotAgent', { timeout: 30_000 }, () => {
  it('runs a turn whose tools go through the conversation\'s MCP endpoint', async () => {
    const { chat, events } = session()
    expect(await chat.send('list my collections')).toEqual({ stopReason: 'end', error: undefined })

    expect(events.filter(e => e.type === 'text').map(e => e.type === 'text' && e.delta)).toEqual(['Looking', '. ', 'Done.'])
    expect(chat.history.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])
    expect(chat.history[1]).toMatchObject({ content: 'Looking. ', thinking: 'Hm.', toolCalls: [{ id: 'call-1', name: 'list_collections' }] })
    expect(JSON.parse(chat.history[2].content).collections[0].name).toBe('Shop')
    expect(events).toContainEqual({ type: 'usage', inputTokens: 115, outputTokens: 20, cachedInputTokens: 100, cacheWriteTokens: 5 })
  })

  it('offers the model no tools but ours, and keeps the user\'s own setup out', async () => {
    const { chat } = session()
    await chat.send('list my collections')
    const [launch] = servers()

    expect(launch.args).toContain('--available-tools=orpheus_app')
    expect(launch.args).toEqual(expect.arrayContaining(['--disable-builtin-mcps', '--no-custom-instructions', '--sync-session=off', '--disable-mcp-server=my server']))
    expect(launch.args!.some(arg => /^--(allow-all|yolo)/.test(arg))).toBe(false)
    expect(launch).toMatchObject({ hasProvider: false, pluginDirOnly: 'true' })
    // The token goes over stdin: other programs can read a command line.
    const [{ params }] = entries('session/new')
    const authorization = params!.mcpServers[0].headers[0].value as string
    expect(authorization).toMatch(/^Bearer .{20,}/)
    expect(launch.args!.join(' ')).not.toContain(authorization.slice('Bearer '.length))
  })

  it('refuses anything Copilot asks permission for', async () => {
    const { chat } = session()
    await chat.send('list my collections')
    expect(entries('reply')).toContainEqual(expect.objectContaining({ result: { outcome: { outcome: 'selected', optionId: 'no' } } }))
  })

  it('sends Orpheus\'s instructions once, and keeps one process for the conversation', async () => {
    const { chat, events } = session()
    await chat.send('remember this')
    await chat.send('what did I say')

    expect(servers()).toHaveLength(1)
    const prompts = entries('session/prompt').map(e => e.params!.prompt as { text: string }[])
    expect(prompts.map(p => p.length)).toEqual([2, 1])
    expect(prompts[0][0].text).toContain('assistant built into Orpheus')
    expect(events).toContainEqual({ type: 'text', delta: 'You said: remember this' })
  })

  it('switches to the chosen model', async () => {
    const { chat } = session('gpt-9-luna')
    await chat.send('one')
    await chat.send('two')
    expect(entries('session/set_config_option').map(e => e.params)).toEqual([{ sessionId: 'session-1', configId: 'model', value: 'gpt-9-luna' }])
  })

  it('stops a turn by cancelling it, keeping the conversation', async () => {
    const { chat } = session()
    const turn = chat.send('slow')
    await expect.poll(() => entries('session/prompt').length, { timeout: 10_000 }).toBe(1)
    chat.stop()
    expect(await turn).toMatchObject({ stopReason: 'aborted' })
    expect(await chat.send('one')).toMatchObject({ stopReason: 'end' })
    expect(servers()).toHaveLength(1)
  })

  it('reports a Copilot that stops mid-turn, and starts a new one next time', async () => {
    const { chat } = session()
    expect(await chat.send('crash')).toEqual({ stopReason: 'error', error: 'Copilot stopped (exit code 3).' })
    expect(await chat.send('one')).toMatchObject({ stopReason: 'end' })
    expect(servers()).toHaveLength(2)
  })

  it('tells a signed-out user what to do', async () => {
    process.env.FAKE_COPILOT_SIGNED_OUT = '1'
    const { chat } = session()
    expect(await chat.send('one')).toMatchObject({ stopReason: 'error', error: expect.stringMatching(/not signed in.*"copilot login" in a terminal/) })
    expect(await agent().status()).toMatchObject({ installed: true, version: '9.9.9', supported: true, signedIn: false })
  })

  it('checks the sign-in without leaving a session behind', async () => {
    expect(await agent().status()).toMatchObject({ supported: true, signedIn: true })
    expect(entries('session/new')).toHaveLength(0)
  })

  it('lists each model once, with what it costs of the plan', async () => {
    expect(await agent().listModels()).toEqual([
      { id: 'auto', displayName: 'Auto', supportsTools: true, cost: 'subscription' },
      { id: 'gpt-9-luna', displayName: 'GPT-9 Luna', details: '0.3x', supportsTools: true, cost: 'subscription' },
    ])
  })
})
