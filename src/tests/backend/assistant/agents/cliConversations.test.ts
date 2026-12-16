/** What every CLI backend promises about a conversation, whatever protocol it speaks. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ClaudeCodeAgent } from '@/backend/assistant/agents/claudeCodeAgent'
import { CodexAgent } from '@/backend/assistant/agents/codexAgent'
import { CopilotAgent } from '@/backend/assistant/agents/copilotAgent'
import { LocalCliHost } from '@/backend/assistant/agents/localCliHost'
import { RunningConversations } from '@/backend/assistant/agents/runningConversations'
import { ChatSession } from '@/backend/assistant/chatSession'
import { fixtureServer } from '../__fixtures__/fixtureServer'
import type { AgentEvent } from '@shared/assistant/llm/chatProvider'

type Entry = { pid: number; kind: string; args?: string[] }

const CLIS = [
  { name: 'Claude Code', fake: 'fakeClaude.mjs', log: 'FAKE_CLAUDE_LOG', Agent: ClaudeCodeAgent, server: '--print', turn: 'user' },
  { name: 'Codex', fake: 'fakeCodex.mjs', log: 'FAKE_CODEX_LOG', Agent: CodexAgent, server: 'app-server', turn: 'turn/start' },
  { name: 'Copilot', fake: 'fakeCopilot.mjs', log: 'FAKE_COPILOT_LOG', Agent: CopilotAgent, server: '--acp', turn: 'session/prompt' },
]

let root: string
let log: string
let open: ChatSession | undefined

// Each test starts several processes, which can take a while on a busy machine.
describe.each(CLIS)('a conversation with $name', { timeout: 30_000 }, cli => {
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orpheus-cli-')))
    log = path.join(root, 'calls.jsonl')
    writeFileSync(log, '')
    process.env[cli.log] = log
  })

  afterEach(async () => {
    await open?.reset()
    open = undefined
    delete process.env[cli.log]
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  const entries = (kind: string) =>
    readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Entry).filter(e => e.kind === kind)
  const processes = () => entries('launch').filter(e => e.args?.[0] === cli.server)

  function start(models: string[] = ['one']) {
    const events: AgentEvent[] = []
    const conversations = new RunningConversations()
    let turn = 0
    const chat = new ChatSession({
      createServer: options => fixtureServer(options).server,
      // A new backend object every turn, as Orpheus may make: the conversation must carry on.
      provider: () => new cli.Agent(new LocalCliHost({
        path: '',
        workDir: path.join(root, 'work'),
        launcher: { executable: process.execPath, prefixArgs: [fileURLToPath(new URL(`../__fixtures__/${cli.fake}`, import.meta.url))] },
      }), conversations),
      model: () => models[Math.min(turn++, models.length - 1)],
      emit: event => events.push(event),
    })
    open = chat
    return { chat, events, said: () => events.filter(e => e.type === 'text').map(e => e.type === 'text' && e.delta).join('') }
  }

  it('keeps one process, which remembers it, also when the model changes', async () => {
    const { chat, said } = start(['one', 'two'])
    await chat.send('remember this')
    expect(await chat.send('what did I say')).toMatchObject({ stopReason: 'end' })
    expect(said()).toContain('You said: remember this')
    expect(processes()).toHaveLength(1)
    // Nothing is told twice to a CLI that remembers.
    expect(JSON.stringify(entries(cli.turn))).not.toContain('earlier_conversation')
  })

  it('stops a turn without losing the conversation', async () => {
    const { chat, said } = start()
    await chat.send('remember this')
    const turn = chat.send('slow')
    await expect.poll(() => entries(cli.turn).length, { timeout: 10_000 }).toBe(2)
    chat.stop()
    expect(await turn).toEqual({ stopReason: 'aborted', error: undefined })
    await chat.send('what did I say')
    expect(said()).toContain('You said: remember this')
    expect(processes()).toHaveLength(1)
  })

  it('tells a new process what was said, after the old one crashed', async () => {
    const { chat } = start()
    await chat.send('remember this')
    expect(await chat.send('crash')).toMatchObject({ stopReason: 'error', error: expect.stringMatching(new RegExp(`^${cli.name}`)) })
    expect(await chat.send('carry on')).toMatchObject({ stopReason: 'end' })
    expect(processes()).toHaveLength(2)

    const sent = JSON.stringify(entries(cli.turn).at(-1))
    for (const part of ['earlier_conversation', 'remember this', 'Looking. ', 'list_collections', 'Shop', 'carry on']) expect(sent).toContain(part)

    // Once told, the new process remembers by itself.
    await chat.send('what did I say')
    expect(JSON.stringify(entries(cli.turn).at(-1))).not.toContain('earlier_conversation')
  })

  it('ends its process with the conversation, and starts the next without it', async () => {
    const { chat } = start()
    await chat.send('remember this')
    await chat.reset()
    await expect.poll(() => entries('exit').length, { timeout: 10_000 }).toBe(1)
    await chat.send('hello')
    expect(processes()).toHaveLength(2)
    expect(JSON.stringify(entries(cli.turn).at(-1))).not.toContain('remember this')
  })
})
