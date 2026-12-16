/**
 * CLIs in a WSL distribution, with wsl.exe and the CLIs faked and the rest
 * real: each fake CLI starts the bridge as a separate program, which carries
 * its tool calls to the conversation's HTTP endpoint.
 */
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ClaudeCodeAgent } from '@/backend/assistant/agents/claudeCodeAgent'
import { RunningConversations } from '@/backend/assistant/agents/runningConversations'
import { CopilotAgent } from '@/backend/assistant/agents/copilotAgent'
import type { CliAgent } from '@/backend/assistant/agents/cliAgent'
import { CodexAgent } from '@/backend/assistant/agents/codexAgent'
import { Wsl } from '@/backend/assistant/agents/wsl'
import { WslCliHost } from '@/backend/assistant/agents/wslCliHost'
import { ChatSession } from '@/backend/assistant/chatSession'
import { fixtureServer } from '../__fixtures__/fixtureServer'
import type { AgentEvent } from '@shared/assistant/llm/chatProvider'

const fakeWsl = fileURLToPath(new URL('../__fixtures__/fakeWsl.mjs', import.meta.url))
const wsl = new Wsl({ executable: process.execPath, prefixArgs: [fakeWsl] })

let root: string
let log: string
const open: ChatSession[] = []

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'orpheus-wsl-'))
  log = path.join(root, 'calls.jsonl')
  writeFileSync(log, '')
  process.env.FAKE_CODEX_LOG = log
})

afterEach(async () => {
  await Promise.all(open.splice(0).map(chat => chat.reset()))
  delete process.env.FAKE_CODEX_LOG
  delete process.env.FAKE_CODEX_SIGNED_OUT
  delete process.env.FAKE_WSL_NO_INTEROP
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function host(options: { distro?: string; path?: string } = {}): WslCliHost {
  return new WslCliHost({
    distro: options.distro ?? 'Ubuntu',
    path: options.path ?? '',
    workDirName: 'codex',
    bridge: { executable: process.execPath, script: inject('mcpBridgePath') },
    wsl,
  })
}

function agent(options: { distro?: string; path?: string } = {}): CodexAgent {
  return new CodexAgent(host(options), new RunningConversations())
}

function session(backend: CliAgent = agent()) {
  const events: AgentEvent[] = []
  const chat = new ChatSession({
    createServer: options => fixtureServer(options).server,
    provider: () => backend,
    model: () => 'gpt-9-sol',
    emit: event => events.push(event),
  })
  open.push(chat)
  return { chat, events }
}

type Entry = { kind: string; args?: string[]; hasOpenAiKey?: boolean; hasToken?: boolean; params?: Record<string, unknown> }

function entries(kind: string): Entry[] {
  return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Entry).filter(e => e.kind === kind)
}

// Each turn starts about ten processes, which can take a while on a busy machine.
describe('Codex in WSL', { timeout: 30_000 }, () => {
  it('runs a turn whose tool calls reach Orpheus through the bridge', async () => {
    const { chat, events } = session()
    expect(await chat.send('list my collections')).toEqual({ stopReason: 'end', error: undefined })

    const result = events.find(e => e.type === 'tool-result')
    expect(result?.type === 'tool-result' && JSON.parse(result.result.content).collections[0].name).toBe('Shop')
  })

  it('gives Codex Linux paths, its token outside the command line, and no API key from the profile', async () => {
    const { chat } = session()
    await chat.send('list my collections')

    const launch = entries('launch').find(e => e.args?.[0] === 'app-server')!
    expect(launch.hasToken).toBe(true)
    expect(launch.hasOpenAiKey).toBe(false)
    const orpheus = launch.args!.find(a => a.startsWith('mcp_servers.orpheus='))!
    expect(orpheus).toContain('env_vars=["ORPHEUS_MCP_TOKEN","WSL_INTEROP"]')
    expect(orpheus).toContain('default_tools_approval_mode="approve"')
    expect(launch.args).toContain('mcp_servers.my-server.enabled=false')
    expect(entries('thread/start')[0].params).toMatchObject({ cwd: '/home/me/.cache/orpheus-api/codex', sandbox: 'read-only' })
  })

  it('reports the distribution with the status', async () => {
    expect(await agent().status()).toEqual({
      provider: 'codex', distro: 'Ubuntu', installed: true, path: '/home/me/.local/bin/codex', version: '9.9.9',
      supported: true, signedIn: true, plan: 'plus',
    })
  })

  it('says what is wrong when the distribution or the CLI is missing', async () => {
    expect(await agent({ distro: 'Gone' }).status()).toMatchObject({ installed: false, error: expect.stringContaining('no distribution named Gone') })
    expect(await agent({ path: '/opt/codex' }).status()).toMatchObject({ installed: false, error: expect.stringContaining('not found at /opt/codex in Ubuntu') })
  })

  it('explains that a turn needs interop when the distribution has it off', async () => {
    process.env.FAKE_WSL_NO_INTEROP = '1'
    const { chat } = session()
    expect(await chat.send('one')).toMatchObject({ stopReason: 'error', error: expect.stringContaining('Turn on interop') })
  })

  it('says where to sign in', async () => {
    process.env.FAKE_CODEX_SIGNED_OUT = '1'
    const { chat } = session()
    expect(await chat.send('one')).toMatchObject({ stopReason: 'error', error: expect.stringContaining('"codex login" in Ubuntu') })
  })

  it('signs in and updates in the distribution', async () => {
    expect(await agent().terminalCommand('signIn')).toEqual({
      executable: process.execPath,
      args: [fakeWsl, '--distribution', 'Ubuntu', '--cd', '~', '--exec', 'env', 'PATH=/home/me/.local/bin:/usr/bin', '/home/me/.local/bin/codex', 'login'],
    })
  })
})

describe('the other CLIs in WSL', { timeout: 30_000 }, () => {
  it.each([
    ['Claude Code', () => new ClaudeCodeAgent(host(), new RunningConversations())],
    ['Copilot', () => new CopilotAgent(host(), new RunningConversations())],
  ])('%s reaches Orpheus\'s tools through the bridge', async (_name, create) => {
    const { chat, events } = session(create())
    expect(await chat.send('list my collections')).toEqual({ stopReason: 'end', error: undefined })
    const result = events.find(e => e.type === 'tool-result')
    expect(result?.type === 'tool-result' && JSON.parse(result.result.content).collections[0].name).toBe('Shop')
  })
})

describe('Wsl', () => {
  it('lists the user\'s distributions, without Docker\'s', async () => {
    expect(await wsl.distributions()).toEqual(['Ubuntu'])
  })

  it('lists none when WSL is not installed', async () => {
    expect(await new Wsl({ executable: path.join(root, 'no-wsl.exe'), prefixArgs: [] }).distributions()).toEqual([])
  })

  it('shares added variables after the ones the user already shares', () => {
    const before = process.env.WSLENV
    process.env.WSLENV = 'MINE/p'
    try {
      expect(wsl.environment({ TOKEN: 't' })).toMatchObject({ TOKEN: 't', WSLENV: 'MINE/p:TOKEN' })
    } finally {
      if (before === undefined) delete process.env.WSLENV
      else process.env.WSLENV = before
    }
  })
})
