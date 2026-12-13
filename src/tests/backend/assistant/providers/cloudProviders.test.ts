/**
 * The three cloud adapters against fake SDK clients that emit the shapes each
 * official SDK documents. Live verification against the real APIs is opt-in
 * (see live/providers.live.test.ts).
 */
import { describe, expect, it } from 'vitest'
import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import { ApiError } from '@google/genai'
import { AnthropicProvider, toAnthropicMessages, type AnthropicClient } from '@/backend/assistant/providers/anthropicProvider'
import { OpenAIProvider, toOpenAIMessages, type OpenAIClient } from '@/backend/assistant/providers/openAIProvider'
import { GeminiProvider, toGeminiContents, type GeminiClient } from '@/backend/assistant/providers/geminiProvider'
import type { ChatEvent, ChatMessage, ChatRequest } from '@shared/assistant/llm/chatProvider'

const request = (overrides: Partial<ChatRequest> = {}): ChatRequest => ({
  model: 'm', system: 'sys', messages: [{ role: 'user', content: 'hi' }],
  tools: [{ name: 'list_collections', description: 'Lists', inputSchema: { type: 'object', properties: {} } }],
  ...overrides,
})

async function collect(iterable: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const events: ChatEvent[] = []
  for await (const event of iterable) events.push(event)
  return events
}

const done = (events: ChatEvent[]) => events.at(-1) as Extract<ChatEvent, { type: 'done' }>
const texts = (events: ChatEvent[], type: 'text' | 'thinking') =>
  events.filter(e => e.type === type).map((e: any) => e.delta).join('')

/** An error of an SDK's typed class, without needing its constructor arguments. */
function sdkError<T extends object>(cls: abstract new (...args: any[]) => T, message: string, status?: number): T {
  return Object.assign(Object.create(cls.prototype), { message, status }) as T
}

// A conversation exercising replay: one tool round, then a new question.
const history: ChatMessage[] = [
  { role: 'user', content: 'list' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'list_collections', arguments: {} }, { id: 'c2', name: 'list_environments', arguments: {} }] },
  { role: 'tool', toolCallId: 'c1', name: 'list_collections', content: '{"collections":[]}' },
  { role: 'tool', toolCallId: 'c2', name: 'list_environments', content: 'boom', isError: true },
  { role: 'assistant', content: 'None.' },
  { role: 'user', content: 'thanks' },
]

// ── Anthropic ─────────────────────────────────────────────────────

function fakeAnthropic(events: any[], final: any, options: { error?: unknown } = {}) {
  const calls: any[] = []
  const client = {
    beta: { messages: { stream: (params: any) => {
      calls.push(params)
      return {
        abort: () => {},
        async *[Symbol.asyncIterator]() { if (options.error) throw options.error; for (const e of events) yield e },
        finalMessage: async () => final,
      }
    } } },
    models: { list: () => (async function* () { yield { id: 'claude-opus-5-5' }; yield { id: 'claude-haiku-4-5' } })() },
  } as unknown as AnthropicClient
  return { client, calls }
}

describe('AnthropicProvider', () => {
  const finalWithTool = {
    stop_reason: 'tool_use',
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 },
    content: [
      { type: 'thinking', thinking: 'I should list.', signature: 'sig-abc' },
      { type: 'text', text: 'Let me look.' },
      { type: 'tool_use', id: 'toolu_1', name: 'list_collections', input: {} },
    ],
  }

  it('streams text and reasoning, and returns tool calls with the raw blocks kept for replay', async () => {
    const { client, calls } = fakeAnthropic([
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'I should list.' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Let me look.' } },
    ], finalWithTool)
    const events = await collect(new AnthropicProvider({ client }).stream(request({ model: 'claude-opus-5-5' })))

    expect(texts(events, 'text')).toBe('Let me look.')
    expect(texts(events, 'thinking')).toBe('I should list.')
    // Input includes cache reads; reads and writes are reported separately.
    expect(events).toContainEqual({ type: 'usage', inputTokens: 100, outputTokens: 5, cachedInputTokens: 90, cacheWriteTokens: 0 })
    expect(done(events)).toMatchObject({
      stopReason: 'tool-use',
      message: {
        content: 'Let me look.', thinking: 'I should list.',
        toolCalls: [{ id: 'toolu_1', name: 'list_collections', arguments: {} }],
        providerData: { provider: 'anthropic', data: finalWithTool.content },
      },
    })

    // Current-model request shape: adaptive thinking shown, cached prefix, refusal fallbacks on.
    expect(calls[0]).toMatchObject({
      model: 'claude-opus-5-5', max_tokens: 64000,
      thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'medium' },
      // Caching: an explicit breakpoint closing tools + system, and automatic
      // caching that moves a breakpoint to the end of the conversation.
      system: [{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }],
      cache_control: { type: 'ephemeral' },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      tools: [{ name: 'list_collections', description: 'Lists', input_schema: { type: 'object', properties: {} } }],
    })
    expect(calls[0].tool_choice).toBeUndefined() // forced tool choice is a 400 on current models
  })

  it('sends neither adaptive thinking nor fallbacks to models that do not take them', async () => {
    const { client, calls } = fakeAnthropic([], { stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [] })
    await collect(new AnthropicProvider({ client }).stream(request({ model: 'claude-haiku-4-5' })))
    expect(calls[0].thinking).toBeUndefined()
    expect(calls[0].fallbacks).toBeUndefined()
  })

  it('reports a refusal, so the turn\'s tools are not run', async () => {
    const { client } = fakeAnthropic([], {
      stop_reason: 'refusal', usage: { input_tokens: 1, output_tokens: 1 },
      content: [{ type: 'tool_use', id: 't', name: 'run_request', input: {} }],
    })
    expect(done(await collect(new AnthropicProvider({ client }).stream(request()))).stopReason).toBe('refusal')
  })

  it('replays its own turns verbatim and sends all tool results in one user message', () => {
    const raw = [{ type: 'thinking', thinking: 'x', signature: 'sig' }, { type: 'tool_use', id: 'c1', name: 'list_collections', input: {} }]
    const messages = toAnthropicMessages([
      history[0],
      { ...(history[1] as any), providerData: { provider: 'anthropic', data: raw } },
      history[2], history[3], history[4], history[5],
    ])
    expect(messages).toEqual([
      { role: 'user', content: 'list' },
      { role: 'assistant', content: raw },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'c1', content: '{"collections":[]}' },
        { type: 'tool_result', tool_use_id: 'c2', content: 'boom', is_error: true },
      ] },
      { role: 'assistant', content: [{ type: 'text', text: 'None.' }] },
      { role: 'user', content: 'thanks' },
    ])
  })

  it('rebuilds another provider\'s turn without its reasoning', () => {
    const [, assistant] = toAnthropicMessages([
      history[0],
      { role: 'assistant', content: 'ok', thinking: 'secret thoughts', toolCalls: [{ id: 'c1', name: 'x', arguments: { a: 1 } }], providerData: { provider: 'gemini', data: [] } },
    ])
    expect(assistant).toEqual({ role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 'c1', name: 'x', input: { a: 1 } }] })
  })

  it('turns typed SDK errors into actionable messages', async () => {
    const { client } = fakeAnthropic([], null, { error: sdkError(Anthropic.AuthenticationError, 'invalid x-api-key', 401) })
    await expect(collect(new AnthropicProvider({ client }).stream(request()))).rejects.toThrow(/rejected the API key/)
  })

  it('asks for a key when none is configured', () => {
    expect(() => new AnthropicProvider({})).toThrow(/API key/)
  })

  it('lists models', async () => {
    const { client } = fakeAnthropic([], null)
    expect((await new AnthropicProvider({ client }).listModels()).map(m => m.id)).toEqual(['claude-opus-5-5', 'claude-haiku-4-5'])
  })
})

// ── OpenAI ────────────────────────────────────────────────────────

function fakeOpenAI(chunks: any[], options: { error?: unknown } = {}) {
  const calls: any[] = []
  const client = {
    chat: { completions: { create: async (params: any) => {
      calls.push(params)
      if (options.error) throw options.error
      return (async function* () { for (const c of chunks) yield c })()
    } } },
    models: { list: () => (async function* () {
      for (const id of ['gpt-5', 'text-embedding-3-small', 'o4-mini', 'gpt-4o-mini-tts', 'whisper-1']) yield { id }
    })() },
  } as unknown as OpenAIClient
  return { client, calls }
}

const chunk = (delta: any, finish_reason: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason }] })

describe('OpenAIProvider', () => {
  it('assembles tool-call arguments streamed in fragments', async () => {
    const { client, calls } = fakeOpenAI([
      chunk({ content: 'Checking.' }),
      chunk({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'get_request', arguments: '{"requ' } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: 'estId":"req_1"}' } }] }),
      chunk({ tool_calls: [{ index: 1, id: 'call_b', function: { name: 'list_collections', arguments: '{}' } }] }),
      chunk({}, 'tool_calls'),
      { choices: [], usage: { prompt_tokens: 50, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 40 } } },
    ])
    const events = await collect(new OpenAIProvider({ client }).stream(request({ model: 'gpt-5', conversationId: 'conv-1' })))

    expect(done(events)).toEqual({
      type: 'done', stopReason: 'tool-use',
      message: { role: 'assistant', content: 'Checking.', toolCalls: [
        { id: 'call_a', name: 'get_request', arguments: { requestId: 'req_1' } },
        { id: 'call_b', name: 'list_collections', arguments: {} },
      ] },
    })
    expect(events).toContainEqual({ type: 'usage', inputTokens: 50, outputTokens: 7, cachedInputTokens: 40 })
    // Every round of one conversation routes to the same prompt cache.
    expect(calls[0]).toMatchObject({ model: 'gpt-5', stream: true, stream_options: { include_usage: true }, prompt_cache_key: 'orpheus-conv-1' })
    expect(calls[0].tools[0]).toEqual({ type: 'function', function: { name: 'list_collections', description: 'Lists', parameters: { type: 'object', properties: {} } } })
  })

  it('maps length and content filtering', async () => {
    const length = fakeOpenAI([chunk({ content: 'cut' }, 'length')])
    expect(done(await collect(new OpenAIProvider({ client: length.client }).stream(request()))).stopReason).toBe('max-tokens')
    const filtered = fakeOpenAI([chunk({}, 'content_filter')])
    expect(done(await collect(new OpenAIProvider({ client: filtered.client }).stream(request()))).stopReason).toBe('refusal')
  })

  it('maps the conversation, with tool calls replayed and results as tool messages', () => {
    expect(toOpenAIMessages('sys', history)).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'list' },
      { role: 'assistant', content: null, tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'list_collections', arguments: '{}' } },
        { id: 'c2', type: 'function', function: { name: 'list_environments', arguments: '{}' } },
      ] },
      { role: 'tool', tool_call_id: 'c1', content: '{"collections":[]}' },
      { role: 'tool', tool_call_id: 'c2', content: 'boom' },
      { role: 'assistant', content: 'None.' },
      { role: 'user', content: 'thanks' },
    ])
  })

  it('lists only chat models', async () => {
    const { client } = fakeOpenAI([])
    expect((await new OpenAIProvider({ client }).listModels()).map(m => m.id)).toEqual(['gpt-5', 'o4-mini'])
  })

  it('explains a quota or rate limit', async () => {
    const { client } = fakeOpenAI([], { error: sdkError(OpenAI.RateLimitError, 'You exceeded your current quota', 429) })
    await expect(collect(new OpenAIProvider({ client }).stream(request()))).rejects.toThrow(/rate limit or quota/)
  })
})

// ── Gemini ────────────────────────────────────────────────────────

function fakeGemini(responses: any[], options: { error?: unknown } = {}) {
  const calls: any[] = []
  const client = {
    models: {
      generateContentStream: async (params: any) => {
        calls.push(params)
        if (options.error) throw options.error
        return (async function* () { for (const r of responses) yield r })()
      },
      list: async () => (async function* () {
        yield { name: 'models/gemini-3.8-flash', supportedActions: ['generateContent', 'countTokens'] }
        yield { name: 'models/gemini-embedding-2', supportedActions: ['embedContent'] }
        yield { name: 'models/gemini-2.5-pro', supportedActions: ['generateContent'] }
        // generateContent, but not chat: excluded by name
        yield { name: 'models/gemini-2.5-flash-preview-tts', supportedActions: ['generateContent'] }
        yield { name: 'models/gemini-3.1-flash-image', supportedActions: ['generateContent'] }
        yield { name: 'models/gemini-robotics-er-2-preview', supportedActions: ['generateContent'] }
      })(),
    },
  } as unknown as GeminiClient
  return { client, calls }
}

const response = (parts: any[], finishReason?: string, usageMetadata?: any) =>
  ({ candidates: [{ content: { role: 'model', parts }, ...(finishReason ? { finishReason } : {}) }], ...(usageMetadata ? { usageMetadata } : {}) })

describe('GeminiProvider', () => {
  it('streams thoughts and text, gives function calls ids, and keeps the parts for replay', async () => {
    const { client, calls } = fakeGemini([
      response([{ text: 'Planning…', thought: true }]),
      response([{ text: 'Looking now.' }]),
      response([{ functionCall: { name: 'list_collections', args: {} }, thoughtSignature: 'sig-1' }], 'STOP',
        { promptTokenCount: 30, candidatesTokenCount: 8, thoughtsTokenCount: 12, cachedContentTokenCount: 25 }),
    ])
    const events = await collect(new GeminiProvider({ client }).stream(request({ model: 'gemini-3.8-flash' })))

    expect(texts(events, 'thinking')).toBe('Planning…')
    expect(texts(events, 'text')).toBe('Looking now.')
    expect(events).toContainEqual({ type: 'usage', inputTokens: 30, outputTokens: 20, cachedInputTokens: 25 })
    const result = done(events)
    expect(result.stopReason).toBe('tool-use')
    expect(result.message.toolCalls).toEqual([{ id: expect.stringMatching(/^gemini_call_/), name: 'list_collections', arguments: {} }])
    expect((result.message.providerData!.data as any[]).at(-1)).toMatchObject({ thoughtSignature: 'sig-1' })

    expect(calls[0]).toMatchObject({
      model: 'gemini-3.8-flash',
      config: {
        systemInstruction: 'sys', thinkingConfig: { includeThoughts: true },
        tools: [{ functionDeclarations: [{ name: 'list_collections', description: 'Lists', parametersJsonSchema: { type: 'object', properties: {} } }] }],
      },
    })
  })

  it('replays its parts with the thought signature, and echoes only real call ids', async () => {
    const { client } = fakeGemini([response([{ functionCall: { name: 'list_collections', args: {} }, thoughtSignature: 'sig-1' }], 'STOP')])
    const turn = done(await collect(new GeminiProvider({ client }).stream(request()))).message
    const callId = turn.toolCalls![0].id

    const contents = toGeminiContents([
      { role: 'user', content: 'list' },
      turn,
      { role: 'tool', toolCallId: callId, name: 'list_collections', content: '{"collections":[]}' },
      { role: 'tool', toolCallId: 'real-id-7', name: 'list_environments', content: 'boom', isError: true },
    ])

    expect(contents).toEqual([
      { role: 'user', parts: [{ text: 'list' }] },
      { role: 'model', parts: [{ functionCall: { name: 'list_collections', args: {} }, thoughtSignature: 'sig-1' }] },
      { role: 'user', parts: [
        { functionResponse: { name: 'list_collections', response: { output: '{"collections":[]}' } } },
        { functionResponse: { id: 'real-id-7', name: 'list_environments', response: { error: 'boom' } } },
      ] },
    ])
  })

  it('reports a safety block as a refusal', async () => {
    const { client } = fakeGemini([response([], 'SAFETY')])
    expect(done(await collect(new GeminiProvider({ client }).stream(request()))).stopReason).toBe('refusal')
  })

  it('lists only Gemini chat models', async () => {
    const { client } = fakeGemini([])
    expect((await new GeminiProvider({ client }).listModels()).map(m => m.id)).toEqual(['gemini-2.5-pro', 'gemini-3.8-flash'])
  })

  const googleError = (status: number, message: string, prefix = '') =>
    Object.assign(Object.create(ApiError.prototype), {
      status, message: `${prefix}${JSON.stringify({ error: { code: status, message, status: 'X' } })}`,
    })

  it.each([
    [googleError(429, 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 0, model: gemini-3.1-pro'), /no free-tier quota.*Google: Quota exceeded/],
    [googleError(429, 'Quota exceeded for metric: requests per minute, limit: 10', 'got status: RESOURCE_EXHAUSTED. '), /Wait a minute.*limit: 10/],
    [googleError(400, 'API key not valid. Please pass a valid API key.'), /rejected the Gemini API key/],
    [googleError(400, 'User location is not supported for the API use.'), /not offer this Gemini API plan in your location/],
    [googleError(403, 'Method doesn\'t allow unregistered callers.'), /refused this request.*unregistered callers/],
    [googleError(404, 'models/gemini-x is not found for API version v1beta'), /cannot use that model.*not found/],
    // As seen with a real key: Google's JSON error text nested inside the body's message.
    [Object.assign(Object.create(ApiError.prototype), {
      status: 403,
      message: JSON.stringify({ error: { message: JSON.stringify({ error: { code: 403, message: 'Your project has been denied access. Please contact support.', status: 'PERMISSION_DENIED' } }, null, 2), code: 403 } }),
    }), /refused this request for your key\. \(Google: Your project has been denied access\. Please contact support\.\)$/],
  ])('explains Google errors with Google\'s own reason (%#)', async (error, expected) => {
    const { client } = fakeGemini([], { error })
    await expect(collect(new GeminiProvider({ client }).stream(request()))).rejects.toThrow(expected)
  })
})

// ── Stop reasons ──────────────────────────────────────────────────
// Which reason wins when several apply differs by provider, on purpose.

describe('stop reasons', () => {
  const toolBlock = { type: 'tool_use', id: 'toolu_9', name: 'list_collections', input: {} }
  const anthropicFinal = (stop_reason: string, content: any[] = []) =>
    ({ stop_reason, usage: { input_tokens: 1, output_tokens: 1 }, content })

  it.each([
    ['tool_use', [toolBlock], 'tool-use'],
    ['tool_use', [], 'end'],
    ['max_tokens', [toolBlock], 'max-tokens'],
    ['model_context_window_exceeded', [], 'max-tokens'],
    ['refusal', [toolBlock], 'refusal'],
    ['end_turn', [], 'end'],
    ['pause_turn', [], 'end'],
  ])('Anthropic: %s with %j stops as %s', async (reason, content, expected) => {
    const { client } = fakeAnthropic([], anthropicFinal(reason as string, content as any[]))
    expect(done(await collect(new AnthropicProvider({ client }).stream(request()))).stopReason).toBe(expected)
  })

  const openAiCall = chunk({ tool_calls: [{ index: 0, id: 'call_x', function: { name: 'list_collections', arguments: '{}' } }] })
  it.each([
    ['length', true, 'max-tokens'],
    ['content_filter', true, 'refusal'],
    ['tool_calls', true, 'tool-use'],
    ['stop', true, 'tool-use'],
    ['stop', false, 'end'],
    [null, false, 'end'],
  ])('OpenAI: %s, with tool calls %s, stops as %s', async (finish, withCall, expected) => {
    const { client } = fakeOpenAI([...(withCall ? [openAiCall] : []), chunk({}, finish as string | null)])
    expect(done(await collect(new OpenAIProvider({ client }).stream(request()))).stopReason).toBe(expected)
  })

  const geminiCall = { functionCall: { name: 'list_collections', args: {} } }
  it.each([
    ['MAX_TOKENS', true, 'max-tokens'],
    ['SAFETY', true, 'refusal'],
    ['RECITATION', false, 'refusal'],
    ['STOP', true, 'tool-use'],
    ['STOP', false, 'end'],
    [undefined, false, 'end'],
  ])('Gemini: %s, with a function call %s, stops as %s', async (finish, withCall, expected) => {
    const { client } = fakeGemini([response(withCall ? [geminiCall] : [{ text: 'ok' }], finish as string | undefined)])
    expect(done(await collect(new GeminiProvider({ client }).stream(request()))).stopReason).toBe(expected)
  })
})
