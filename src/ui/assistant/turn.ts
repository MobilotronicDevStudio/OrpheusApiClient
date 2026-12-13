/**
 * How one chat turn ends, as the assistant panel shows it.
 *
 * The main process runs the turn and reports its own failures as `error`
 * events, which the panel already shows. The call itself can still fail (no
 * handler, or a message that cannot reach the main process); that failure is
 * returned here so it is shown too, never lost.
 */
import { ErrorCommon } from '@shared/common/errorCommon'
import type { AssistantTurnOutcome } from '@shared/assistant/assistantSettings'

export type TurnEnd =
  /** Finished; anything worth showing already arrived as events. */
  | { kind: 'done' }
  /** Finished early: the i18n key of the line to show. */
  | { kind: 'notice'; key: 'assistant.stopped' | 'assistant.cutOff' }
  | { kind: 'failed'; message: string }

export async function runTurn(send: () => Promise<AssistantTurnOutcome>): Promise<TurnEnd> {
  let outcome: AssistantTurnOutcome
  try {
    outcome = await send()
  } catch (error) {
    console.error('Assistant turn failed:', error)
    return { kind: 'failed', message: ErrorCommon.messageOf(error) }
  }
  if (outcome.stopReason === 'aborted') return { kind: 'notice', key: 'assistant.stopped' }
  if (outcome.stopReason === 'max-tokens') return { kind: 'notice', key: 'assistant.cutOff' }
  return { kind: 'done' }
}
