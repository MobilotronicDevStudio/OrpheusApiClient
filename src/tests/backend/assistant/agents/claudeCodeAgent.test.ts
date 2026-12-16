import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ClaudeCodeAgent } from '@/backend/assistant/agents/claudeCodeAgent'
import { LocalCliHost } from '@/backend/assistant/agents/localCliHost'
import { ClaudeStreamReader } from '@/backend/assistant/agents/claudeStreamReader'
import { CliCommon } from '@/backend/assistant/agents/cliCommon'
import { ChatSession, type ServerOptions } from '@/backend/assistant/chatSession'
import { IN_APP_CLIENT_NAME } from '@/backend/assistant/mcpSession'
import { fixtureServer } from '../__fixtures__/fixtureServer'
import type { AgentEvent } from '@shared/assistant/llm/chatProvider'

const fakeClaude = fileURLToPath(new URL('../__fixtures__/fakeClaude.mjs', import.meta.url))

let root: string
let log: string
const savedKey = process.env.ANTHROPIC_API_KEY

beforeAll(() => {
  // The real path: macOS links its temp folder from /var to /private/var, and a child process reports the latter.
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orpheus-claude-')))
  log = path.join(root, 'calls.jsonl')
  process.env.FAKE_CLAUDE_LOG = log
  // Present in the app's environment, it must not reach the CLI.
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
})

afterAll(() => {
  delete process.env.FAKE_CLAUDE_LOG
  if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = savedKey
  rmSync(root, { recursive: true, force: true })
})

beforeEach(() => writeFileSync(log, ''))

function calls(): { args: string[]; cwd: string; hasAnthropicKey: boolean; hasToken: boolean }[] {
  return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}

function agent(): ClaudeCodeAgent {
  return new ClaudeCodeAgent(new LocalCliHost({
    path: '',
    workDir: path.join(root, 'work'),
    launcher: { executable: process.execPath, prefixArgs: [fakeClaude] },
  }))
}

function session() {
  const events: AgentEvent[] = []
  const servers: ServerOptions[] = []
  const chat = new ChatSession({
    createServer: options => {
      servers.push(options)
      return fixtureServer(options).server
    },
    provider: agent,
    model: () => 'haiku',
    emit: event => events.push(event),
  })
  return { chat, events, servers }
}

describe('ClaudeCodeAgent', () => {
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
    expect(result).toMatchObject({ result: { toolCallId: 'call-1', name: 'list_collections', isError: false } })
    expect(result?.type === 'tool-result' && result.result.content).toMatch(/collection/i)
    expect(events).toContainEqual({ type: 'usage', inputTokens: 115, outputTokens: 20, cachedInputTokens: 100, cacheWriteTokens: 5 })

    expect(chat.history.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])
    expect(chat.history[1]).toMatchObject({ content: 'Looking. ', toolCalls: [{ name: 'list_collections' }] })
    expect(chat.history[3]).toMatchObject({ content: 'Done.' })
  })

  it('runs the CLI with no tools but ours, none of the user\'s settings, and no API key', async () => {
    const { chat } = session()
    await chat.send('list my collections')
    const [call] = calls()

    expect(call.args).toEqual(expect.arrayContaining(['--print', '--strict-mcp-config', '--disable-slash-commands']))
    expect(call.args).toContain('--tools=')
    expect(call.args).toContain('--setting-sources=')
    expect(call.args[call.args.indexOf('--permission-prompts') + 1]).toBe('none')
    expect(call.args[call.args.indexOf('--allowedTools') + 1]).toBe('mcp__orpheus')
    expect(call.args[call.args.indexOf('--model') + 1]).toBe('haiku')
    expect(call.hasAnthropicKey).toBe(false)
    // The token travels in the environment; the command line only names the variable.
    expect(call.hasToken).toBe(true)
    expect(call.args.join(' ')).toContain('${ORPHEUS_MCP_TOKEN}')
    expect(call.cwd).toBe(path.join(root, 'work'))
  })

  it('resumes the CLI\'s conversation on the next turn, with the same body store and as the in-app client', async () => {
    const { chat, servers } = session()
    await chat.send('one')
    await chat.send('two')

    const [first, second] = calls()
    expect(first.args).not.toContain('--resume')
    expect(second.args[second.args.indexOf('--resume') + 1]).toBe('session-1')
    expect(servers).toHaveLength(2)
    expect(servers.every(s => s.clientName === IN_APP_CLIENT_NAME)).toBe(true)
    expect(servers[0].bodies).toBe(servers[1].bodies)
  })

  it('starts a new CLI conversation after a reset', async () => {
    const { chat, servers } = session()
    await chat.send('one')
    await chat.reset()
    await chat.send('two')

    expect(calls()[1].args).not.toContain('--resume')
    expect(servers[0].bodies).not.toBe(servers[1].bodies)
  })

  it('tells a signed-out user what to do', async () => {
    const { chat, events } = session()
    const outcome = await chat.send('signed out')
    expect(outcome).toMatchObject({ stopReason: 'error', error: expect.stringMatching(/not signed in.*"claude auth login" in a terminal/) })
    expect(events.at(-1)).toEqual({ type: 'error', message: outcome.error })
  })

  it('passes on what a failed CLI said', async () => {
    const { chat } = session()
    expect(await chat.send('crash')).toMatchObject({ stopReason: 'error', error: expect.stringContaining('something broke') })
  })

  it('ends the CLI when the user stops the turn', async () => {
    const { chat } = session()
    const started = Date.now()
    const turn = chat.send('slow')
    await new Promise(resolve => setTimeout(resolve, 1_000))
    chat.stop()
    expect(await turn).toMatchObject({ stopReason: 'aborted' })
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('lists the models the CLI offers, as its own picker does, without starting a conversation', async () => {
    const models = await agent().listModels()
    expect(models).toEqual([
      { id: 'default', displayName: 'Default (recommended)', details: 'Opus 9 · Best for everyday tasks', supportsTools: true, cost: 'subscription' },
      { id: 'haiku', displayName: 'Haiku 9', details: 'Fastest for quick answers', supportsTools: true, cost: 'subscription' },
      { id: 'claude-old-1', displayName: 'Old 1', details: 'An older model', supportsTools: true, cost: 'subscription', secondary: true },
    ])
    expect(JSON.stringify(models)).not.toContain('someone@example.com')
    const call = calls().find(c => c.args.includes('--input-format'))!
    expect(call.args).toEqual(expect.arrayContaining(['--input-format', 'stream-json', '--strict-mcp-config']))
    expect(call.args).toContain('--tools=')
    expect(call.hasAnthropicKey).toBe(false)
  })

  it('asks the CLI for its models once', async () => {
    const backend = agent()
    await backend.listModels()
    await backend.listModels()
    expect(calls().filter(c => c.args.includes('--input-format'))).toHaveLength(1)
  })

  it('shows no models while signed out, since the CLI would answer with a generic list', async () => {
    process.env.FAKE_CLAUDE_SIGNED_OUT = '1'
    try {
      const backend = agent()
      await expect(backend.listModels()).rejects.toThrow('Sign in to Claude Code to see your models.')
      expect(calls().some(c => c.args.includes('--input-format'))).toBe(false)
      // Signed in later, the next request finds the models.
      delete process.env.FAKE_CLAUDE_SIGNED_OUT
      expect(await backend.listModels()).toHaveLength(3)
    } finally {
      delete process.env.FAKE_CLAUDE_SIGNED_OUT
    }
  })

  it('gives the sign-in and update commands, for a terminal', async () => {
    const backend = agent()
    expect(await backend.terminalCommand('signIn')).toEqual({ executable: process.execPath, args: [fakeClaude, 'auth', 'login'] })
    expect(await backend.terminalCommand('update')).toEqual({ executable: process.execPath, args: [fakeClaude, 'update'] })
  })

  it('reports a signed-out CLI as installed and up to date, and says nothing of the account', async () => {
    process.env.FAKE_CLAUDE_SIGNED_OUT = '1'
    try {
      const status = await agent().status()
      expect(status).toEqual({ provider: 'claude-code', installed: true, path: process.execPath, version: '9.9.9', supported: true, signedIn: false })
    } finally {
      delete process.env.FAKE_CLAUDE_SIGNED_OUT
    }
  })

  it('reports version, sign-in and plan, never the account', async () => {
    const status = await agent().status()
    expect(status).toMatchObject({ installed: true, version: '9.9.9', supported: true, signedIn: true, plan: 'pro' })
    expect(JSON.stringify(status)).not.toContain('someone@example.com')
  })
})

describe('ClaudeStreamReader', () => {
  function read(...lines: unknown[]) {
    const events: AgentEvent[] = []
    const reader = new ClaudeStreamReader(event => events.push(event))
    for (const line of lines) reader.readLine(typeof line === 'string' ? line : JSON.stringify(line))
    reader.end()
    return { events, reader }
  }

  it('ignores lines that are not JSON, unknown events, and subagents\' messages', () => {
    const { events } = read(
      'Warning: something unrelated',
      { type: 'brand_new', data: 1 },
      { type: 'assistant', parent_tool_use_id: 'task-1', message: { id: 's', content: [{ type: 'text', text: 'inner' }] } },
    )
    expect(events).toEqual([])
  })

  it('keeps tool names of other servers, and trusts is_error over subtype', () => {
    const { events, reader } = read(
      { type: 'assistant', session_id: 'abc', message: { id: 'a', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }] } },
      { type: 'result', subtype: 'success', is_error: true, result: 'Nope' },
    )
    expect(events[0]).toEqual({ type: 'tool-call', call: { id: 't', name: 'Bash', arguments: { command: 'ls' } } })
    expect(reader.outcome).toEqual({ kind: 'error', message: 'Nope' })
    expect(reader.sessionId).toBe('abc')
  })

  it('joins one reply\'s content blocks into one message', () => {
    const { events } = read(
      { type: 'assistant', message: { id: 'a', content: [{ type: 'thinking', thinking: 'hmm' }] } },
      { type: 'assistant', message: { id: 'a', content: [{ type: 'text', text: 'Hello' }] } },
      { type: 'assistant', message: { id: 'b', content: [{ type: 'text', text: 'Again' }] } },
    )
    expect(events).toEqual([
      { type: 'assistant-message', message: { role: 'assistant', content: 'Hello', thinking: 'hmm' } },
      { type: 'assistant-message', message: { role: 'assistant', content: 'Again' } },
    ])
  })
})

describe('CliCommon.locate', () => {
  it('refuses a package manager\'s .cmd shim, which would need a shell', () => {
    const shim = path.join(root, 'claude.cmd')
    writeFileSync(shim, '@echo off')
    expect(() => CliCommon.locate('claude', shim, 'Claude Code')).toThrow(/native build/)
  })

  it('says where it looked when a configured path is wrong', () => {
    expect(() => CliCommon.locate('claude', path.join(root, 'missing.exe'), 'Claude Code')).toThrow(/was not found at/)
  })

  it('finds a CLI in its installer\'s own folder, though that folder isn\'t on the PATH', () => {
    const folder = path.join(root, 'vendor-bin')
    mkdirSync(folder, { recursive: true })
    const program = path.join(folder, process.platform === 'win32' ? 'orpheus-test-cli.exe' : 'orpheus-test-cli')
    writeFileSync(program, '')
    expect(CliCommon.locate('orpheus-test-cli', '', 'Test CLI', [folder])).toBe(program)
    expect(() => CliCommon.locate('orpheus-test-cli', '', 'Test CLI')).toThrow(/not installed/)
  })
})

describe('CliCommon.readRegistryPath', () => {
  it('reads the folders of a saved Windows PATH, expanding its variables', () => {
    const output = [
      '',
      'HKEY_CURRENT_USER\\Environment',
      '    Path    REG_EXPAND_SZ    %USERPROFILE%\\.local\\bin;C:\\Tools;;%localappdata%\\Programs\\OpenAI\\Codex\\bin;%NOT_SET%\\bin',
      '',
    ].join('\r\n')
    expect(CliCommon.readRegistryPath(output, { USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' })).toEqual([
      'C:\\Users\\me\\.local\\bin',
      'C:\\Tools',
      'C:\\Users\\me\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin',
    ])
  })

  it('finds nothing when there is no saved PATH', () => {
    expect(CliCommon.readRegistryPath('ERROR: The system was unable to find the specified registry key or value.', {})).toEqual([])
  })
})
