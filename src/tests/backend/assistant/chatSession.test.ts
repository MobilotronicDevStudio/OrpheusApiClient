import { describe, expect, it } from 'vitest'
import { ChatSession } from '@/backend/assistant/chatSession'
import { fixtureServer } from './__fixtures__/fixtureServer'
import type { AgentEvent, ChatEvent, ChatProvider } from '@shared/assistant/llm/chatProvider'
import type { AgentBackend, AgentTurnRequest } from '@shared/assistant/llm/agentBackend'

/** An agent backend that answers every turn itself and remembers what it was asked to resume. */
function echoAgent(): AgentBackend & { requests: AgentTurnRequest[] } {
  const requests: AgentTurnRequest[] = []
  return {
    kind: 'agent',
    id: 'cli',
    requests,
    listModels: async () => [],
    async runTurn(request) {
      requests.push(request)
      request.onEvent({ type: 'assistant-message', message: { role: 'assistant', content: `cli: ${request.userText}` } })
      return { stopReason: 'end', resumeId: 'cli-conversation' }
    },
  }
}

/** A model that answers every turn with a fixed reply, optionally waiting first. */
function echoProvider(options: { gate?: Promise<void> } = {}): ChatProvider {
  return {
    id: 'echo',
    listModels: async () => [],
    async *stream(request): AsyncIterable<ChatEvent> {
      await options.gate
      if (request.signal?.aborted) {
        yield { type: 'done', stopReason: 'aborted', message: { role: 'assistant', content: '' } }
        return
      }
      const last = request.messages.at(-1)
      const content = `echo: ${last?.role === 'user' ? last.content : ''}`
      yield { type: 'text', delta: content }
      yield { type: 'done', stopReason: 'end', message: { role: 'assistant', content } }
    },
  }
}

function session(provider: ChatProvider, model = 'm') {
  const events: AgentEvent[] = []
  const chat = new ChatSession({
    createServer: () => fixtureServer().server,
    provider: () => provider,
    model: () => model,
    emit: event => events.push(event),
  })
  return { chat, events }
}

describe('ChatSession', () => {
  it('keeps the conversation across turns', async () => {
    const { chat } = session(echoProvider())
    await chat.send('one')
    await chat.send('two')
    expect(chat.history.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(chat.history[3]).toMatchObject({ content: 'echo: two' })
  })

  it('asks for a model before doing anything', async () => {
    const { chat, events } = session(echoProvider(), '')
    expect(await chat.send('hi')).toMatchObject({ stopReason: 'error', error: expect.stringMatching(/model/) })
    expect(events).toEqual([{ type: 'error', message: expect.stringMatching(/model/) }])
    expect(chat.history).toEqual([])
  })

  it('refuses a second message while a turn is running, and stops on request', async () => {
    let release!: () => void
    const { chat } = session(echoProvider({ gate: new Promise(r => { release = r }) }))

    const first = chat.send('slow')
    expect(chat.busy).toBe(true)
    expect(await chat.send('impatient')).toMatchObject({ stopReason: 'error' })

    chat.stop()
    release()
    expect(await first).toMatchObject({ stopReason: 'aborted' })
    expect(chat.busy).toBe(false)
  })

  it('starts over after a reset', async () => {
    const { chat } = session(echoProvider())
    await chat.send('one')
    await chat.reset()
    expect(chat.history).toEqual([])
    await chat.send('two')
    expect(chat.history.map(m => m.role)).toEqual(['user', 'assistant'])
  })

  it('starts over when an agent backend moves to another place', async () => {
    const windows = echoAgent()
    const wsl = { ...echoAgent(), place: 'Ubuntu' }
    let current: AgentBackend = windows
    const chat = new ChatSession({
      createServer: options => fixtureServer(options).server,
      provider: () => current,
      model: () => 'm',
      emit: () => {},
    })
    await chat.send('one')
    current = wsl
    await chat.send('two')
    await chat.send('three')

    expect(wsl.requests.map(r => r.resumeId)).toEqual([undefined, 'cli-conversation'])
    expect(chat.history.map(m => m.content)).not.toContain('one')
    await chat.reset()
  })

  it('starts over when the conversation moves to or from an agent backend, but not between chat providers', async () => {
    const agent = echoAgent()
    let current: ChatProvider | AgentBackend = echoProvider()
    const chat = new ChatSession({
      createServer: () => fixtureServer().server,
      provider: () => current,
      model: () => 'm',
      emit: () => {},
    })

    await chat.send('api one')
    current = { ...echoProvider(), id: 'other-api' }
    await chat.send('api two')
    expect(chat.history).toHaveLength(4)

    current = agent
    await chat.send('cli one')
    await chat.send('cli two')
    expect(chat.history.map(m => m.content)).toEqual(['cli one', 'cli: cli one', 'cli two', 'cli: cli two'])
    expect(agent.requests.map(r => r.resumeId)).toEqual([undefined, 'cli-conversation'])

    current = echoProvider()
    await chat.send('api three')
    expect(chat.history.map(m => m.content)).toEqual(['api three', 'echo: api three'])
  })
})
