import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RunningConversations } from '@/backend/assistant/agents/runningConversations'
import { CodexAgent, type CodexConversation } from '@/backend/assistant/agents/codexAgent'
import { LocalCliHost } from '@/backend/assistant/agents/localCliHost'
import { CodexTurnReader } from '@/backend/assistant/agents/codexTurnReader'
import { ChatSession, type ServerOptions } from '@/backend/assistant/chatSession'
import { IN_APP_CLIENT_NAME } from '@/backend/assistant/mcpSession'
import { preferredModel } from '@shared/assistant/llm/modelCatalog'
import { fixtureServer } from '../__fixtures__/fixtureServer'
import type { AgentEvent } from '@shared/assistant/llm/chatProvider'

const fakeCodex = fileURLToPath(new URL('../__fixtures__/fakeCodex.mjs', import.meta.url))

let root: string
let log: string
const savedKey = process.env.OPENAI_API_KEY
const open: ChatSession[] = []
const conversations = new RunningConversations<CodexConversation>()

beforeAll(() => {
  // The real path: macOS links its temp folder from /var to /private/var, and a child process reports the latter.
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orpheus-codex-')))
  log = path.join(root, 'calls.jsonl')
  process.env.FAKE_CODEX_LOG = log
  // Present in the app's environment, it must not reach the CLI.
  process.env.OPENAI_API_KEY = 'sk-test'
})

afterAll(() => {
  delete process.env.FAKE_CODEX_LOG
  if (savedKey === undefined) delete process.env.OPENAI_API_KEY
  else process.env.OPENAI_API_KEY = savedKey
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

beforeEach(() => writeFileSync(log, ''))


afterEach(async () => {
  // Ends each test's conversations; no Codex process may outlive them.
  await Promise.all(open.splice(0).map(chat => chat.reset()))
  await until(() => appServerLaunches().every(launch => entries('exit').some(e => e.pid === launch.pid)))
  delete process.env.FAKE_CODEX_SIGNED_OUT
  delete process.env.FAKE_CODEX_ODD_SERVER
})

type Entry = { pid: number; kind: string; args?: string[]; cwd?: string; hasOpenAiKey?: boolean; hasToken?: boolean; params?: Record<string, unknown>; id?: string; error?: string }

function entries(kind?: string): Entry[] {
  const all = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Entry)
  return kind ? all.filter(e => e.kind === kind) : all
}

function appServerLaunches(): Entry[] {
  return entries('launch').filter(e => e.args?.[0] === 'app-server')
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

function agent(): CodexAgent {
  return new CodexAgent(new LocalCliHost({
    path: '',
    workDir: path.join(root, 'work'),
    launcher: { executable: process.execPath, prefixArgs: [fakeCodex] },
  }), conversations)
}

function session() {
  const events: AgentEvent[] = []
  const servers: ServerOptions[] = []
  const chat = new ChatSession({
    createServer: options => {
      servers.push(options)
      return fixtureServer(options).server
    },
    // A new backend object every turn, as Orpheus may make: the conversation must carry on.
    provider: agent,
    model: () => 'gpt-9-sol',
    emit: event => events.push(event),
  })
  open.push(chat)
  return { chat, events, servers }
}

// Each test starts several processes, which can take a while on a busy machine.
describe('CodexAgent', { timeout: 30_000 }, () => {
  it('runs a turn whose tools go through the conversation\'s MCP endpoint', async () => {
    const { chat, events } = session()
    const outcome = await chat.send('list my collections')

    expect(outcome).toEqual({ stopReason: 'end', error: undefined })
    expect(events.filter(e => e.type === 'text')).toEqual([
      { type: 'text', delta: 'Looking. ' },
      { type: 'text', delta: 'Done.' },
    ])
    expect(events).toContainEqual({ type: 'tool-call', call: { id: 'call-1', name: 'list_collections', arguments: {} } })
    const result = events.find(e => e.type === 'tool-result')
    expect(result).toMatchObject({ result: { toolCallId: 'call-1', name: 'list_collections' } })
    expect(result?.type === 'tool-result' && result.result.content).toMatch(/collection/i)
    expect(events).toContainEqual({ type: 'usage', inputTokens: 115, outputTokens: 20, cachedInputTokens: 100, cacheWriteTokens: 5 })

    expect(chat.history.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])
    expect(chat.history[1]).toMatchObject({ content: 'Looking. ', toolCalls: [{ name: 'list_collections' }] })
    expect(chat.history[3]).toMatchObject({ content: 'Done.' })
  })

  it('declines anything Codex asks, so no turn waits on a prompt nobody sees', async () => {
    const { chat } = session()
    await chat.send('list my collections')
    expect(entries('reply')).toContainEqual(expect.objectContaining({ id: 'approval-1', error: expect.any(String) }))
  })

  it('runs Codex with no tools but ours, none of the user\'s MCP servers, nothing written and no API key', async () => {
    const { chat } = session()
    await chat.send('list my collections')
    const [launch] = appServerLaunches()
    const settings = launch.args!.filter((_, i) => launch.args![i - 1] === '-c')

    for (const feature of ['shell_tool', 'unified_exec', 'plugins', 'apps', 'browser_use', 'computer_use', 'multi_agent']) {
      expect(settings).toContain(`features.${feature}=false`)
    }
    expect(settings).toContain('web_search="disabled"')
    expect(settings).toContain('mcp_servers.node_repl.enabled=false')
    expect(settings).toContain('mcp_servers.my-server.enabled=false')
    const orpheus = settings.find(s => s.startsWith('mcp_servers.orpheus='))!
    expect(orpheus).toMatch(/url="http:\/\/127\.0\.0\.1:\d+\/mcp"/)
    expect(orpheus).toContain('default_tools_approval_mode="approve"')
    // The token travels in the environment; the command line only names the variable.
    expect(orpheus).toContain('bearer_token_env_var="ORPHEUS_MCP_TOKEN"')
    expect(launch.hasToken).toBe(true)
    expect(launch.hasOpenAiKey).toBe(false)
    expect(launch.cwd).toBe(path.join(root, 'work'))

    const [thread] = entries('thread/start')
    expect(thread.params).toMatchObject({ sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true, model: 'gpt-9-sol', cwd: path.join(root, 'work') })
    expect(thread.params!.baseInstructions).toEqual(expect.any(String))
  })

  it('keeps one Codex process and thread for the whole conversation', async () => {
    const { chat, events, servers } = session()
    await chat.send('remember this')
    await chat.send('what did I say')

    expect(appServerLaunches()).toHaveLength(1)
    expect(entries('thread/start')).toHaveLength(1)
    expect(entries('turn/start').map(e => e.params!.threadId)).toEqual(['thread-1', 'thread-1'])
    expect(events).toContainEqual({ type: 'text', delta: 'You said: remember this' })
    expect(servers.every(s => s.clientName === IN_APP_CLIENT_NAME)).toBe(true)
  })

  it('ends the Codex process with the conversation, and starts afresh after a reset', async () => {
    const { chat } = session()
    await chat.send('one')
    const [first] = appServerLaunches()
    await chat.reset()
    // Exits are matched by process: an earlier test's Codex may still be logging its own.
    await until(() => entries('exit').some(e => e.pid === first.pid))
    await chat.send('two')

    const launches = appServerLaunches()
    expect(launches).toHaveLength(2)
    expect(launches[1].pid).not.toBe(first.pid)
  })

  it('finishes a turn whose reply and notifications arrive in one read', async () => {
    const { chat, events } = session()
    const outcome = await chat.send('burst')
    expect(outcome).toMatchObject({ stopReason: 'end' })
    expect(events.filter(e => e.type === 'text')).toEqual([{ type: 'text', delta: 'All at once.' }])
  })

  it('stops a turn by interrupting it, keeping the conversation', async () => {
    const { chat } = session()
    const turn = chat.send('slow')
    await until(() => entries('turn/start').length === 1)
    chat.stop()
    expect(await turn).toMatchObject({ stopReason: 'aborted' })
    expect(entries('turn/interrupt')).toHaveLength(1)

    await chat.send('what did I say')
    expect(appServerLaunches()).toHaveLength(1)
  })

  it('reports a failed turn with Codex\'s own reason', async () => {
    const { chat, events } = session()
    const outcome = await chat.send('fail')
    expect(outcome).toEqual({ stopReason: 'error', error: 'Codex: The model is overloaded.' })
    expect(events.at(-1)).toEqual({ type: 'error', message: outcome.error })
  })

  it('reports a Codex that stops mid-turn, and starts a new one next time', async () => {
    const { chat } = session()
    const outcome = await chat.send('crash')
    expect(outcome).toEqual({ stopReason: 'error', error: 'Codex stopped before finishing its reply.' })

    expect(await chat.send('one')).toMatchObject({ stopReason: 'end' })
    expect(appServerLaunches()).toHaveLength(2)
  })

  it('tells a signed-out user what to do, before starting a conversation', async () => {
    process.env.FAKE_CODEX_SIGNED_OUT = '1'
    const { chat } = session()
    const outcome = await chat.send('one')
    expect(outcome).toMatchObject({ stopReason: 'error', error: expect.stringMatching(/not signed in.*"codex login" in a terminal/) })
    expect(entries('thread/start')).toHaveLength(0)
  })

  it('refuses to run when one of the user\'s MCP servers can\'t be turned off', async () => {
    process.env.FAKE_CODEX_ODD_SERVER = '1'
    const { chat } = session()
    const outcome = await chat.send('one')
    expect(outcome).toMatchObject({ stopReason: 'error', error: expect.stringContaining('"odd.name"') })
    expect(appServerLaunches()).toHaveLength(0)
  })

  it('lists the models Codex\'s own picker shows, starting on Codex\'s default', async () => {
    const models = await agent().listModels()
    expect(models).toEqual([
      { id: 'gpt-9-sol', displayName: 'GPT-9 Sol', details: 'For everyday work', recommended: true, supportsTools: true, cost: 'subscription' },
      { id: 'gpt-9-luna', displayName: 'GPT-9 Luna', details: 'Fast and light', supportsTools: true, cost: 'subscription' },
    ])
    expect(JSON.stringify(models)).not.toContain('someone@example.com')
    expect(preferredModel('codex', models)).toBe('gpt-9-sol')
    // Asking for models starts no conversation, and leaves no process behind.
    expect(entries('thread/start')).toHaveLength(0)
    await until(() => appServerLaunches().every(launch => entries('exit').some(e => e.pid === launch.pid)))
  })

  it('shows no models while signed out, since Codex would answer with a generic list', async () => {
    process.env.FAKE_CODEX_SIGNED_OUT = '1'
    await expect(agent().listModels()).rejects.toThrow('Sign in to Codex to see your models.')
  })

  it('reports version, sign-in and plan, never the account', async () => {
    const status = await agent().status()
    expect(status).toEqual({ provider: 'codex', installed: true, path: process.execPath, version: '9.9.9', supported: true, signedIn: true, plan: 'plus' })

    process.env.FAKE_CODEX_SIGNED_OUT = '1'
    expect(await agent().status()).toEqual({ provider: 'codex', installed: true, path: process.execPath, version: '9.9.9', supported: true, signedIn: false })
  })

  it('gives the sign-in and update commands, for a terminal', async () => {
    expect(await agent().terminalCommand('signIn')).toEqual({ executable: process.execPath, args: [fakeCodex, 'login'] })
    expect(await agent().terminalCommand('update')).toEqual({ executable: process.execPath, args: [fakeCodex, 'update'] })
  })
})

describe('CodexTurnReader', () => {
  function read(...messages: [string, Record<string, unknown>][]) {
    const events: AgentEvent[] = []
    const reader = new CodexTurnReader(event => events.push(event))
    reader.setTurn('t1')
    for (const [method, params] of messages) reader.read(method, params)
    return { events, reader }
  }

  it('ignores other turns, other servers\' tools and unknown notifications', () => {
    const { events } = read(
      ['item/agentMessage/delta', { turnId: 't2', delta: 'not ours' }],
      ['item/started', { turnId: 't1', item: { type: 'mcpToolCall', id: 'c', server: 'someone-else', tool: 'x' } }],
      ['some/new', { turnId: 't1' }],
    )
    expect(events).toEqual([])
  })

  it('keeps reasoning with the reply, and marks a failed tool call', () => {
    const { events, reader } = read(
      ['item/reasoning/summaryTextDelta', { turnId: 't1', delta: 'Thinking' }],
      ['item/completed', { turnId: 't1', item: { type: 'reasoning', summary: ['Thinking'] } }],
      ['item/started', { turnId: 't1', item: { type: 'mcpToolCall', id: 'c1', server: 'orpheus', tool: 'run_request', arguments: { id: 'r' } } }],
      ['item/completed', { turnId: 't1', item: { type: 'mcpToolCall', id: 'c1', server: 'orpheus', tool: 'run_request', status: 'failed', error: { message: 'Declined' } } }],
      ['turn/completed', { turn: { id: 't1', status: 'completed' } }],
    )
    expect(events).toEqual([
      { type: 'thinking', delta: 'Thinking' },
      { type: 'tool-call', call: { id: 'c1', name: 'run_request', arguments: { id: 'r' } } },
      { type: 'assistant-message', message: { role: 'assistant', content: '', thinking: 'Thinking', toolCalls: [{ id: 'c1', name: 'run_request', arguments: { id: 'r' } }] } },
      { type: 'tool-result', result: { role: 'tool', toolCallId: 'c1', name: 'run_request', content: 'Declined', isError: true } },
    ])
    expect(reader.outcome).toEqual({ kind: 'end' })
  })

  it('holds back what comes before the turn is known, then keeps only that turn', () => {
    const events: AgentEvent[] = []
    const reader = new CodexTurnReader(event => events.push(event))
    // Codex's reply to turn/start and the turn's first notifications can arrive together.
    reader.read('item/agentMessage/delta', { turnId: 'other', delta: 'not ours' })
    reader.read('item/agentMessage/delta', { turnId: 't1', delta: 'ours' })
    expect(events).toEqual([])
    reader.setTurn('t1')
    expect(events).toEqual([{ type: 'text', delta: 'ours' }])
  })

  it('ends as aborted when interrupted, and as an error when Codex stops', () => {
    expect(read(['turn/completed', { turn: { id: 't1', status: 'interrupted' } }]).reader.outcome).toEqual({ kind: 'aborted' })
    expect(read(['orpheus/exited', {}]).reader.outcome).toEqual({ kind: 'error', message: 'Codex stopped before finishing its reply.' })
  })
})
