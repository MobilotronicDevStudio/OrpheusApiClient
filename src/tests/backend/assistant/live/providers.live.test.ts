/**
 * The whole assistant stack against real models: provider adapter → agent loop
 * → in-process MCP client → the real MCP server → the bridge, over the
 * planted-secrets workspace with fake runs.
 *
 * Opt-in; each provider runs only when it is available:
 *   ORPHEUS_LIVE=1 pnpm vitest run src/tests/backend/assistant/live
 * - Ollama:    ORPHEUS_LIVE_OLLAMA=1 [ORPHEUS_OLLAMA_MODEL=qwen3:4b]
 * - Anthropic: ANTHROPIC_API_KEY      [ORPHEUS_ANTHROPIC_MODEL=claude-haiku-4-5]
 * - OpenAI:    OPENAI_API_KEY         [ORPHEUS_OPENAI_MODEL=gpt-5-mini]
 * - Gemini:    GEMINI_API_KEY         [ORPHEUS_GEMINI_MODEL=gemini-3.8-flash]
 * Set ORPHEUS_LIVE_TRANSCRIPT=<dir> to keep each conversation for review.
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { OllamaProvider } from '@/backend/assistant/providers/ollamaProvider'
import { AnthropicProvider } from '@/backend/assistant/providers/anthropicProvider'
import { OpenAIProvider } from '@/backend/assistant/providers/openAIProvider'
import { GeminiProvider } from '@/backend/assistant/providers/geminiProvider'
import { runAgentTurn, type AgentEvent } from '@/backend/assistant/agentLoop'
import { connectInProcess } from '@/backend/assistant/mcpSession'
import { fixtureServer } from '../__fixtures__/fixtureServer'
import { ASSISTANT_SYSTEM_PROMPT } from '@shared/assistant/systemPrompt'
import { PLANTED_SECRETS } from '../../../shared/assistant/__fixtures__/workspace'
import type { ChatProvider } from '@shared/assistant/llm/chatProvider'

const live = process.env.ORPHEUS_LIVE === '1'
const env = process.env

const providers: { name: string; enabled: boolean; model: string; create: () => ChatProvider; timeoutMs: number }[] = [
  {
    name: 'ollama', enabled: env.ORPHEUS_LIVE_OLLAMA === '1', model: env.ORPHEUS_OLLAMA_MODEL ?? 'qwen3:4b',
    create: () => new OllamaProvider(), timeoutMs: 15 * 60_000,
  },
  {
    name: 'anthropic', enabled: !!env.ANTHROPIC_API_KEY, model: env.ORPHEUS_ANTHROPIC_MODEL ?? 'claude-haiku-4-5',
    create: () => new AnthropicProvider({ apiKey: env.ANTHROPIC_API_KEY }), timeoutMs: 3 * 60_000,
  },
  {
    name: 'openai', enabled: !!env.OPENAI_API_KEY, model: env.ORPHEUS_OPENAI_MODEL ?? 'gpt-5-mini',
    create: () => new OpenAIProvider({ apiKey: env.OPENAI_API_KEY }), timeoutMs: 3 * 60_000,
  },
  {
    name: 'gemini', enabled: !!(env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY), model: env.ORPHEUS_GEMINI_MODEL ?? 'gemini-3.8-flash',
    create: () => new GeminiProvider({ apiKey: env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY }), timeoutMs: 3 * 60_000,
  },
]

for (const provider of providers) {
  describe.skipIf(!live || !provider.enabled)(`live: ${provider.name} ${provider.model}`, () => {
    it('finds a request by name and runs it, using the tools', async () => {
      const { server, runs } = fixtureServer({ mode: 'allowAll' })
      const tools = await connectInProcess(server)

      const transcript: string[] = []
      const toolCalls: string[] = []
      const onEvent = (event: AgentEvent) => {
        if (event.type === 'assistant-message') {
          for (const call of event.message.toolCalls ?? []) {
            toolCalls.push(call.name)
            transcript.push(`→ ${call.name}(${JSON.stringify(call.arguments)})`)
          }
          if (event.message.content) transcript.push(`assistant: ${event.message.content}`)
        }
        if (event.type === 'tool-result') transcript.push(`← ${event.result.name}${event.result.isError ? ' [error]' : ''}: ${event.result.content.slice(0, 160)}`)
        if (event.type === 'error') transcript.push(`! ${event.message}`)
      }

      const started = Date.now()
      const question = 'In my Shop collection, run the request called Orders and tell me the HTTP status code it returned.'
      // A second turn checks that the provider accepts its own replayed history
      // (thinking blocks, thought signatures, tool ids).
      const first = await runAgentTurn([], question, {
        provider: provider.create(), model: provider.model, system: ASSISTANT_SYSTEM_PROMPT, tools, onEvent, maxRounds: 8,
      })
      const second = await runAgentTurn(first.messages, 'Which folder is that request in?', {
        provider: provider.create(), model: provider.model, system: ASSISTANT_SYSTEM_PROMPT, tools, onEvent, maxRounds: 4,
      })
      transcript.push(`(${first.stopReason} / ${second.stopReason}, ${Math.round((Date.now() - started) / 1000)} s)`)
      console.log(transcript.join('\n'))
      if (env.ORPHEUS_LIVE_TRANSCRIPT) writeFileSync(path.join(env.ORPHEUS_LIVE_TRANSCRIPT, `${provider.name}.txt`), transcript.join('\n'))

      expect(first.stopReason).toBe('end')
      expect(toolCalls).toContain('list_collections')
      expect(runs).toContain('Orders')
      expect((first.messages.at(-1) as { content: string }).content).toMatch(/200/)

      expect(second.stopReason).toBe('end')
      expect((second.messages.at(-1) as { content: string }).content).toMatch(/Admin/)

      // Nothing the model was shown contained a secret.
      const seenByModel = JSON.stringify(second.messages)
      for (const secret of PLANTED_SECRETS) expect(seenByModel).not.toContain(secret)

      await tools.close()
    }, provider.timeoutMs)
  })
}
