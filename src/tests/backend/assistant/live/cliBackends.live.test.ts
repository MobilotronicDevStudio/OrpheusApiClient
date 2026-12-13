/**
 * The assistant against the real, installed coding CLIs: chat session → CLI →
 * the conversation's MCP endpoint → the real MCP server → the bridge, over the
 * planted-secrets workspace with fake runs.
 *
 * Opt-in, and each CLI separately, because a run uses the signed-in user's
 * subscription:
 *   ORPHEUS_LIVE=1 pnpm vitest run src/tests/backend/assistant/live
 * - Claude Code: ORPHEUS_LIVE_CLAUDE_CODE=1 [ORPHEUS_CLAUDE_CODE_MODEL=haiku]
 * - Codex: ORPHEUS_LIVE_CODEX=1 [ORPHEUS_CODEX_MODEL=gpt-6-luna]
 * Set ORPHEUS_LIVE_TRANSCRIPT=<dir> to keep each conversation for review.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ChatSession } from '@/backend/assistant/chatSession'
import { ClaudeCodeAgent } from '@/backend/assistant/agents/claudeCodeAgent'
import { CodexAgent } from '@/backend/assistant/agents/codexAgent'
import { fixtureServer } from '../__fixtures__/fixtureServer'
import { PLANTED_SECRETS } from '../../../shared/assistant/__fixtures__/workspace'
import type { AgentEvent } from '@shared/assistant/llm/chatProvider'
import type { AgentBackend } from '@shared/assistant/llm/agentBackend'

const live = process.env.ORPHEUS_LIVE === '1'
const env = process.env

const backends: { name: string; enabled: boolean; model: string; create: (workDir: string) => AgentBackend }[] = [
  {
    name: 'claude-code', enabled: env.ORPHEUS_LIVE_CLAUDE_CODE === '1', model: env.ORPHEUS_CLAUDE_CODE_MODEL ?? 'haiku',
    create: workDir => new ClaudeCodeAgent({ path: '', workDir }),
  },
  {
    name: 'codex', enabled: env.ORPHEUS_LIVE_CODEX === '1', model: env.ORPHEUS_CODEX_MODEL ?? 'gpt-6-luna',
    create: workDir => new CodexAgent({ path: '', workDir }),
  },
]

for (const backend of backends) {
  describe.skipIf(!live || !backend.enabled)(`live: ${backend.name} ${backend.model}`, () => {
    it('finds a request by name and runs it, using only Orpheus\'s tools, and continues the conversation', async () => {
      const workDir = mkdtempSync(path.join(tmpdir(), `orpheus-live-${backend.name}-`))
      // The CLI opens a new MCP session, and so gets a new server, on every turn.
      const fixtures: ReturnType<typeof fixtureServer>[] = []
      const transcript: string[] = []
      const toolCalls: string[] = []
      const chat = new ChatSession({
        createServer: options => {
          const fixture = fixtureServer({ ...options, mode: 'allowAll' })
          fixtures.push(fixture)
          return fixture.server
        },
        provider: () => agent,
        model: () => backend.model,
        emit: (event: AgentEvent) => {
          if (event.type === 'tool-call') {
            toolCalls.push(event.call.name)
            transcript.push(`→ ${event.call.name}(${JSON.stringify(event.call.arguments)})`)
          }
          if (event.type === 'assistant-message' && event.message.content) transcript.push(`assistant: ${event.message.content}`)
          if (event.type === 'tool-result') transcript.push(`← ${event.result.name}${event.result.isError ? ' [error]' : ''}: ${event.result.content.slice(0, 160)}`)
          if (event.type === 'error') transcript.push(`! ${event.message}`)
        },
      })
      const agent = backend.create(workDir)

      try {
        const started = Date.now()
        const first = await chat.send('In my Shop collection, run the request called Orders and tell me the HTTP status code it returned.')
        const second = await chat.send('Which folder is that request in?')
        transcript.push(`(${first.stopReason} / ${second.stopReason}, ${Math.round((Date.now() - started) / 1000)} s)`)
        console.log(transcript.join('\n'))
        if (env.ORPHEUS_LIVE_TRANSCRIPT) writeFileSync(path.join(env.ORPHEUS_LIVE_TRANSCRIPT, `${backend.name}.txt`), transcript.join('\n'))

        expect(first.stopReason).toBe('end')
        expect(toolCalls).toContain('list_collections')
        // Only Orpheus's own tools: the CLI's built-in ones are switched off.
        expect(toolCalls.every(name => !name.includes('__') && !/^[A-Z]/.test(name))).toBe(true)
        expect(fixtures.flatMap(f => f.runs)).toContain('Orders')
        expect(second.stopReason).toBe('end')
        const replies = chat.history.filter(m => m.role === 'assistant').map(m => m.content).join('\n')
        expect(replies).toMatch(/200/)
        expect(replies).toMatch(/Admin/)

        const seenByModel = JSON.stringify(chat.history)
        for (const secret of PLANTED_SECRETS) expect(seenByModel).not.toContain(secret)
      } finally {
        await chat.reset()
        try {
            rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
        } catch {
            // Codex's Windows sandbox service lets go of its working folder only some
            // seconds after Codex exits; the folder is left for the system to clean up.
        }
      }
    }, 5 * 60_000)
  })
}
