/**
 * One-click assistant actions: buttons elsewhere in the app ("Explain this
 * failure", "Write tests for this"…) hand a ready-made message to the chat.
 *
 * The workspace opens the assistant panel when a prompt is queued, and the
 * panel sends it once it is ready. The message names the request or run by
 * its id, so the assistant needs no lookup and the user sees exactly what
 * was asked.
 */
import { ref } from 'vue'

export const pendingPrompt = ref<string | null>(null)

export function askAssistant(text: string): void {
  pendingPrompt.value = text
}

export function takePendingPrompt(): string | null {
  const text = pendingPrompt.value
  pendingPrompt.value = null
  return text
}

export type ResponseAction = 'explain' | 'tests' | 'contract'
