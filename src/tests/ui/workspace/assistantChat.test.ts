import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@shared/assistant/llm/chatProvider'
import type { AssistantTurnOutcome } from '@shared/assistant/assistantSettings'
import { AssistantChat } from '@/ui/workspace/assistantChat'
import { IN_APP_CLIENT, type ChangeCard } from '@/ui/assistant/changes'

/** A chat whose turn plays the given events, then ends with the outcome. */
function setup(events: AgentEvent[] = [], outcome: AssistantTurnOutcome = { stopReason: 'end' }) {
  const reset = vi.fn(async () => {})
  const chat: AssistantChat = new AssistantChat({
    send: async () => {
      events.forEach(event => chat.onEvent(null, event))
      return outcome
    },
    stop: vi.fn(),
    reset,
    t: key => `t:${key}`,
    onGrow: () => {}
  })
  const shape = () => chat.items.map(({ id: _id, ...item }) => item)
  return { chat, reset, shape }
}

describe('AssistantChat', () => {
  it('shows the message, the streamed reply, and a tool call with its result', async () => {
    const { chat, shape } = setup([
      { type: 'thinking', delta: 'Let me ' },
      { type: 'thinking', delta: 'look.' },
      { type: 'tool-call', call: { id: 'c1', name: 'list_collections', arguments: {} } },
      { type: 'tool-result', result: { toolCallId: 'c1', content: '[]', isError: false } },
      { type: 'text', delta: 'You have ' },
      { type: 'text', delta: 'none.' },
      { type: 'assistant-message', message: { role: 'assistant', content: 'You have none.' } },
      { type: 'usage', inputTokens: 10, outputTokens: 4, cachedInputTokens: 2 },
    ] as AgentEvent[])
    chat.draft = '  What do I have?  '
    await chat.send()

    expect(shape()).toEqual([
      { kind: 'user', text: 'What do I have?' },
      { kind: 'assistant', text: 'You have none.', thinking: 'Let me look.', streaming: false },
      { kind: 'tool', callId: 'c1', name: 'list_collections', args: {}, status: 'done', result: '[]' },
    ])
    expect(chat.draft).toBe('')
    expect(chat.busy).toBe(false)
    expect(chat.tokens).toEqual({ input: 10, output: 4, cached: 2 })
  })

  it('drops a reply that never said anything', async () => {
    const { chat, shape } = setup([
      { type: 'text', delta: '  ' },
      { type: 'error', message: 'The model refused.' },
    ] as AgentEvent[], { stopReason: 'error', error: 'The model refused.' })
    await chat.send('hi')
    expect(shape()).toEqual([
      { kind: 'user', text: 'hi' },
      { kind: 'error', text: 'The model refused.' },
    ])
  })

  it('says when a turn was stopped, and marks unfinished tools as failed', async () => {
    const { chat, shape } = setup([
      { type: 'tool-call', call: { id: 'c1', name: 'run_request', arguments: { id: 'r1' } } },
    ] as AgentEvent[], { stopReason: 'aborted' })
    await chat.send('run it')
    expect(shape().slice(1)).toEqual([
      { kind: 'tool', callId: 'c1', name: 'run_request', args: { id: 'r1' }, status: 'error' },
      { kind: 'notice', text: 't:assistant.stopped' },
    ])
  })

  it('shows a send that failed before the turn ran', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const chat = new AssistantChat({
      send: () => Promise.reject(new Error('No handler')),
      stop: () => {}, reset: async () => {}, t: key => key, onGrow: () => {}
    })
    await chat.send('hi')
    expect(chat.items.at(-1)).toMatchObject({ kind: 'error', text: 'No handler' })
    expect(chat.busy).toBe(false)
    quiet.mockRestore()
  })

  it('ignores blank messages', async () => {
    const { chat } = setup()
    await chat.send('   ')
    expect(chat.items).toEqual([])
  })

  it('attaches an in-app change card to the running update_request call', () => {
    const { chat } = setup()
    chat.onEvent(null, { type: 'tool-call', call: { id: 'c1', name: 'update_request', arguments: {} } } as AgentEvent)
    const cards = [{ id: 7, client: 'claude-code' }, { id: 8, client: IN_APP_CLIENT }] as ChangeCard[]
    chat.linkCards(cards)
    chat.linkCards(cards)
    expect(chat.items.find(i => i.kind === 'tool')).toMatchObject({ changeId: 8 })
    expect([...chat.linkedCardIds]).toEqual([8])
  })

  it('starts over with an empty conversation', async () => {
    const { chat, reset } = setup([{ type: 'usage', inputTokens: 5 }] as AgentEvent[])
    await chat.send('hi')
    await chat.newChat()
    expect(reset).toHaveBeenCalled()
    expect(chat.items).toEqual([])
    expect(chat.tokens).toEqual({ input: 0, output: 0, cached: 0 })
  })
})
