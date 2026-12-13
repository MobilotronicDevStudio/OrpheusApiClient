import { describe, expect, it, vi } from 'vitest'
import { runTurn } from '@/ui/assistant/turn'

describe('runTurn', () => {
  it('returns a failed call as a failure, instead of losing it', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const end = await runTurn(() => Promise.reject(new Error("No handler registered for 'assistant:send'")))
    expect(end).toEqual({ kind: 'failed', message: "No handler registered for 'assistant:send'" })
    expect(quiet).toHaveBeenCalled()
    quiet.mockRestore()
  })

  it('says when the turn was stopped or cut off', async () => {
    expect(await runTurn(async () => ({ stopReason: 'aborted' }))).toEqual({ kind: 'notice', key: 'assistant.stopped' })
    expect(await runTurn(async () => ({ stopReason: 'max-tokens' }))).toEqual({ kind: 'notice', key: 'assistant.cutOff' })
  })

  it('adds nothing for a finished turn, or for an error the session already reported', async () => {
    expect(await runTurn(async () => ({ stopReason: 'end' }))).toEqual({ kind: 'done' })
    expect(await runTurn(async () => ({ stopReason: 'error', error: 'shown as an event' }))).toEqual({ kind: 'done' })
  })
})
