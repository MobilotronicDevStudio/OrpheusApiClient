import { describe, expect, it } from 'vitest'
import { OllamaProvider, splitLeakedThinking, toOllamaMessages, type OllamaClient } from '@/backend/assistant/providers/ollamaProvider'
import type { ChatEvent, ChatRequest } from '@shared/assistant/llm/chatProvider'

type Chunk = { message?: { content?: string; thinking?: string; tool_calls?: any[] }; done?: boolean; done_reason?: string; prompt_eval_count?: number; eval_count?: number }

/** A fake SDK client streaming the given chunks and recording the chat request. */
function fakeClient(chunks: Chunk[], options: { capabilities?: string[]; chatError?: unknown } = {}) {
  const calls: any[] = []
  let aborted = false
  const client = {
    async chat(request: any) {
      calls.push(request)
      if (options.chatError) throw options.chatError
      return {
        abort: () => { aborted = true },
        async *[Symbol.asyncIterator]() {
          for (const chunk of chunks) {
            if (aborted) throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
            yield chunk
          }
        },
      }
    },
    async list() {
      return { models: [
        { name: 'qwen3:4b', size: 2_497_000_000, details: { parameter_size: '4.0B', quantization_level: 'Q4_K_M' } },
        { name: 'tiny:1b' },
      ] }
    },
    async show({ model }: { model: string }) {
      return {
        capabilities: model === 'tiny:1b' ? ['completion'] : options.capabilities ?? ['completion', 'tools', 'thinking'],
        // As over the wire: a plain object keyed by architecture.
        model_info: model === 'tiny:1b' ? { 'llama.context_length': 8192 } : { 'qwen3.context_length': 262144 },
      }
    },
  } as unknown as OllamaClient
  return { client, calls }
}

const request = (overrides: Partial<ChatRequest> = {}): ChatRequest => ({
  model: 'qwen3:4b', system: 'sys', messages: [{ role: 'user', content: 'hi' }],
  tools: [{ name: 'list_collections', description: 'Lists', inputSchema: { type: 'object', properties: {} } }],
  ...overrides,
})

async function collect(iterable: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const events: ChatEvent[] = []
  for await (const event of iterable) events.push(event)
  return events
}

describe('OllamaProvider', () => {
  it('streams text and thinking, and ends with the assembled message', async () => {
    const { client, calls } = fakeClient([
      { message: { thinking: 'Let me ' } }, { message: { thinking: 'think.' } },
      { message: { content: 'Hello ' } }, { message: { content: 'there.' } },
      { done: true, done_reason: 'stop', prompt_eval_count: 12, eval_count: 5 },
    ])
    const events = await collect(new OllamaProvider({ client }).stream(request()))

    expect(events.filter(e => e.type === 'text').map((e: any) => e.delta).join('')).toBe('Hello there.')
    expect(events).toContainEqual({ type: 'usage', inputTokens: 12, outputTokens: 5 })
    expect(events.at(-1)).toEqual({
      type: 'done', stopReason: 'end',
      message: { role: 'assistant', content: 'Hello there.', thinking: 'Let me think.' },
    })

    // Context size set explicitly, thinking requested separately, tools mapped.
    expect(calls[0]).toMatchObject({
      model: 'qwen3:4b', stream: true, think: true, options: { num_ctx: 16384 },
      // Kept loaded so its prompt state is reused across a pause.
      keep_alive: '30m',
      tools: [{ type: 'function', function: { name: 'list_collections', description: 'Lists' } }],
    })
    expect(calls[0].messages[0]).toEqual({ role: 'system', content: 'sys' })
  })

  it('gives tool calls ids and ends the turn as tool use', async () => {
    const { client } = fakeClient([
      { message: { tool_calls: [{ function: { name: 'list_collections', arguments: {} } }] } },
      { done: true, done_reason: 'stop' },
    ])
    const events = await collect(new OllamaProvider({ client }).stream(request()))
    const done = events.at(-1) as Extract<ChatEvent, { type: 'done' }>

    expect(done.stopReason).toBe('tool-use')
    expect(done.message.toolCalls).toEqual([{ id: expect.stringMatching(/^ollama_call_/), name: 'list_collections', arguments: {} }])
  })

  it('reports a length cut-off as max-tokens', async () => {
    const { client } = fakeClient([{ message: { content: 'partial' } }, { done: true, done_reason: 'length' }])
    const events = await collect(new OllamaProvider({ client }).stream(request()))
    expect(events.at(-1)).toMatchObject({ stopReason: 'max-tokens' })
  })

  it('does not request thinking from a model that cannot think', async () => {
    const { client, calls } = fakeClient([{ done: true, done_reason: 'stop' }])
    await collect(new OllamaProvider({ client }).stream(request({ model: 'tiny:1b' })))
    expect(calls[0].think).toBeUndefined()
  })

  it('moves reasoning leaked into the reply back out of it', async () => {
    const { client } = fakeClient([
      { message: { content: 'I should call the tool.\n</think>\n\nHere you go.' } },
      { done: true, done_reason: 'stop' },
    ], { capabilities: ['completion', 'tools'] })
    const events = await collect(new OllamaProvider({ client }).stream(request()))
    expect((events.at(-1) as any).message).toEqual({
      role: 'assistant', content: 'Here you go.', thinking: 'I should call the tool.',
    })
  })

  it('stops promptly when aborted, and reports it', async () => {
    const controller = new AbortController()
    const { client } = fakeClient([{ message: { content: 'a' } }, { message: { content: 'b' } }, { done: true }])
    const events: ChatEvent[] = []
    for await (const event of new OllamaProvider({ client }).stream(request({ signal: controller.signal }))) {
      events.push(event)
      if (event.type === 'text') controller.abort()
    }
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'aborted', message: { content: 'a' } })
  })

  it.each([
    [Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }), /not running at http:\/\/127\.0\.0\.1:11434/],
    [Object.assign(new Error('model "qwen9" not found'), { status_code: 404 }), /ollama pull qwen3:4b/],
    [Object.assign(new Error('registry.ollama.ai/library/tiny does not support tools'), { status_code: 400 }), /cannot use tools/],
  ])('turns SDK errors into actionable messages (%s)', async (error, expected) => {
    const { client } = fakeClient([], { chatError: error })
    await expect(collect(new OllamaProvider({ client }).stream(request()))).rejects.toThrow(expected)
  })

  it('lists models with their support, size, and the context Orpheus will actually use', async () => {
    const { client } = fakeClient([])
    expect(await new OllamaProvider({ client }).listModels()).toEqual([
      {
        id: 'qwen3:4b', supportsTools: true, supportsThinking: true, cost: 'local',
        // The model allows 256K; Orpheus asks for its configured 16K.
        contextWindow: 16384, details: '4.0B parameters · Q4_K_M · 2.5 GB',
      },
      // A model whose native window is below the setting reports its own.
      { id: 'tiny:1b', supportsTools: false, supportsThinking: false, cost: 'local', contextWindow: 8192 },
    ])
  })
})

describe('toOllamaMessages', () => {
  it('maps the neutral conversation, replaying tool calls and results', () => {
    expect(toOllamaMessages('sys', [
      { role: 'user', content: 'list' },
      { role: 'assistant', content: '', thinking: 'hmm', toolCalls: [{ id: 'c1', name: 'list_collections', arguments: { a: 1 } }] },
      { role: 'tool', toolCallId: 'c1', name: 'list_collections', content: '{"collections":[]}' },
      { role: 'assistant', content: 'None.' },
    ])).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'list' },
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'list_collections', arguments: { a: 1 } } }] },
      { role: 'tool', content: '{"collections":[]}', tool_name: 'list_collections' },
      { role: 'assistant', content: 'None.' },
    ])
  })
})

describe('splitLeakedThinking', () => {
  it('leaves ordinary content alone', () => {
    expect(splitLeakedThinking('Just an answer.')).toEqual({ content: 'Just an answer.' })
  })
  it('handles an opening tag too', () => {
    expect(splitLeakedThinking('<think>plan</think>answer')).toEqual({ content: 'answer', thinking: 'plan' })
  })
})

describe('OllamaProvider stop reasons', () => {
  const call = { message: { tool_calls: [{ function: { name: 'list_collections', arguments: {} } }] } }
  it.each([
    ['length', true, 'tool-use'],
    ['length', false, 'max-tokens'],
    ['stop', true, 'tool-use'],
    ['stop', false, 'end'],
  ])('%s, with tool calls %s, stops as %s', async (reason, withCall, expected) => {
    const { client } = fakeClient([...(withCall ? [call] : []), { done: true, done_reason: reason as string }])
    const events = await collect(new OllamaProvider({ client }).stream(request()))
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: expected })
  })
})
