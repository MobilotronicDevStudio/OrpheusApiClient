import { describe, expect, it } from 'vitest'
import { runAgentTurn, type AgentEvent } from '@/backend/assistant/agentLoop'
import { connectInProcess, type ToolSession } from '@/backend/assistant/mcpSession'
import { fixtureServer } from './__fixtures__/fixtureServer'
import type {
  AssistantMessage,
  ChatEvent,
  ChatProvider,
  ChatRequest,
} from '@shared/assistant/llm/chatProvider'

/** A model that plays back one scripted turn per call, recording what it was sent. */
function scriptedProvider(turns: ((request: ChatRequest) => ChatEvent[])[]) {
  const requests: ChatRequest[] = []
  const provider: ChatProvider = {
    id: 'scripted',
    listModels: async () => [],
    async *stream(request) {
      requests.push(structuredClone({ ...request, signal: undefined }))
      const turn = turns[requests.length - 1]
      if (!turn) throw new Error('script exhausted')
      for (const event of turn(request)) yield event
    },
  }
  return { provider, requests }
}

const reply = (content: string): ChatEvent[] => [
  { type: 'text', delta: content },
  { type: 'done', stopReason: 'end', message: { role: 'assistant', content } },
]

const callTools = (...calls: { id: string; name: string; arguments?: Record<string, unknown> }[]): ChatEvent[] => {
  const message: AssistantMessage = {
    role: 'assistant', content: '',
    toolCalls: calls.map(c => ({ id: c.id, name: c.name, arguments: c.arguments ?? {} })),
  }
  return [
    ...message.toolCalls!.map(call => ({ type: 'tool-call' as const, call })),
    { type: 'done', stopReason: 'tool-use', message },
  ]
}

async function requestId(tools: ToolSession, name: string): Promise<string> {
  const listing = JSON.parse((await tools.callTool('list_collections', {})).content)
  const all: { id: string; name: string }[] = []
  const walk = (node: any) => { all.push(...(node.requests ?? [])); (node.folders ?? []).forEach(walk) }
  listing.collections.forEach(walk)
  return all.find(r => r.name === name)!.id
}

async function setup(options: Parameters<typeof fixtureServer>[0] = {}) {
  const { server, runs } = fixtureServer(options)
  return { tools: await connectInProcess(server), runs }
}

describe('runAgentTurn', () => {
  it('runs tools, feeds results back, and ends on the model\'s answer', async () => {
    const { tools } = await setup()
    const { provider, requests } = scriptedProvider([
      () => callTools({ id: 'a', name: 'list_collections' }),
      () => reply('You have one collection, Shop.'),
    ])
    const events: AgentEvent[] = []

    const result = await runAgentTurn([], 'What collections do I have?', {
      provider, model: 'm', system: 'sys', tools, onEvent: e => events.push(e),
    })

    expect(result.stopReason).toBe('end')
    expect(result.messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])

    // The second request carried the tool result, matched to its call.
    const toolMessage = requests[1].messages[2]
    expect(toolMessage).toMatchObject({ role: 'tool', toolCallId: 'a', name: 'list_collections', isError: false })
    expect((toolMessage as any).content).toContain('"name":"Shop"')

    // Every request offered the server's tools and the system prompt.
    expect(requests[0].tools.map(t => t.name)).toContain('run_request')
    expect(requests[0].system).toBe('sys')
    expect(events.filter(e => e.type === 'tool-result')).toHaveLength(1)
  })

  it('runs several calls from one turn and returns their results in call order', async () => {
    const { tools } = await setup()
    const { provider, requests } = scriptedProvider([
      () => callTools({ id: 'x', name: 'list_environments' }, { id: 'y', name: 'list_collections' }),
      () => reply('done'),
    ])

    await runAgentTurn([], 'go', { provider, model: 'm', system: 's', tools })

    expect(requests[1].messages.slice(2).map((m: any) => m.toolCallId)).toEqual(['x', 'y'])
  })

  it('runs a request end to end through the real server', async () => {
    const { tools, runs } = await setup({ mode: 'allowAll' })
    const orders = await requestId(tools, 'Orders')
    const { provider } = scriptedProvider([
      () => callTools({ id: '1', name: 'list_collections' }),
      () => callTools({ id: '2', name: 'run_request', arguments: { requestId: orders } }),
      () => reply('Orders returned 200.'),
    ])

    const result = await runAgentTurn([], 'Run Orders', { provider, model: 'm', system: 's', tools })

    expect(runs).toEqual(['Orders'])
    expect((result.messages[4] as any).content).toContain('"status":200')
  })

  it('passes a declined run back to the model as an error result', async () => {
    const { tools, runs } = await setup({ mode: 'ask', approve: false })
    const health = await requestId(tools, 'Health')
    const { provider, requests } = scriptedProvider([
      () => callTools({ id: '1', name: 'list_collections' }),
      () => callTools({ id: '2', name: 'run_request', arguments: { requestId: health } }),
      () => reply('Understood, not running it.'),
    ])

    await runAgentTurn([], 'Run Health', { provider, model: 'm', system: 's', tools })

    expect(runs).toEqual([])
    expect(requests[2].messages[4]).toMatchObject({ role: 'tool', isError: true })
    expect((requests[2].messages[4] as any).content).toMatch(/declined/)
  })

  it('gives invalid tool arguments back to the model to correct', async () => {
    const { tools } = await setup()
    const { provider, requests } = scriptedProvider([
      () => callTools({ id: '1', name: 'get_request', arguments: { wrong: true } }),
      () => reply('Sorry.'),
    ])

    await runAgentTurn([], 'x', { provider, model: 'm', system: 's', tools })
    expect(requests[1].messages[2]).toMatchObject({ role: 'tool', isError: true })
  })

  it('stops at the round limit with a well-formed history', async () => {
    const { tools } = await setup()
    const loop = () => callTools({ id: String(Math.random()), name: 'list_environments' })
    const { provider } = scriptedProvider([loop, loop, loop])

    const result = await runAgentTurn([], 'x', { provider, model: 'm', system: 's', tools, maxRounds: 2 })

    expect(result.stopReason).toBe('max-rounds')
    expect(result.messages.at(-1)!.role).toBe('tool')
  })

  it('closes calls with results when the user stops mid-turn', async () => {
    const { tools } = await setup()
    const controller = new AbortController()
    const { provider } = scriptedProvider([
      () => { controller.abort(); return callTools({ id: '1', name: 'list_collections' }) },
    ])

    const result = await runAgentTurn([], 'x', { provider, model: 'm', system: 's', tools, signal: controller.signal })

    expect(result.stopReason).toBe('aborted')
    expect(result.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: '1', isError: true })
  })

  it('closes calls left by a reply that was cut off', async () => {
    const { tools } = await setup()
    const message: AssistantMessage = {
      role: 'assistant', content: '', toolCalls: [{ id: 'cut', name: 'list_collections', arguments: {} }],
    }
    const { provider } = scriptedProvider([() => [{ type: 'done', stopReason: 'max-tokens', message }]])

    const result = await runAgentTurn([], 'x', { provider, model: 'm', system: 's', tools })

    expect(result.stopReason).toBe('max-tokens')
    expect(result.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'cut', isError: true })
  })

  it('reports a provider failure without throwing, keeping the user message', async () => {
    const { tools } = await setup()
    const provider: ChatProvider = {
      id: 'broken', listModels: async () => [],
      // eslint-disable-next-line require-yield
      async *stream() { throw new Error('Ollama is not running') },
    }
    const events: AgentEvent[] = []

    const result = await runAgentTurn([], 'hello', { provider, model: 'm', system: 's', tools, onEvent: e => events.push(e) })

    expect(result).toMatchObject({ stopReason: 'error', error: 'Ollama is not running' })
    expect(result.messages).toEqual([{ role: 'user', content: 'hello' }])
    expect(events).toEqual([{ type: 'error', message: 'Ollama is not running' }])
  })
})
