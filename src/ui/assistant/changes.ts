/**
 * Changes the assistant has proposed or made, shown as cards in the chat.
 *
 * The workspace (SplitLayout) creates a card when the MCP server proposes a
 * change, and the chat panel renders it. A pending card waits for the user's
 * Apply or Discard; an applied one offers Undo. Cards live for the session,
 * across new chats, so a change can still be undone after the conversation
 * moved on.
 */
import { reactive } from 'vue'
import type { DiffLine } from '@shared/assistant/lineDiff'

export type ChangeStatus = 'pending' | 'applied' | 'discarded' | 'undone'

export interface ChangeSection {
  /** The request's definition (method, URL, headers, query, auth, body), one script, or a suite's or plan's definition or rules. */
  field: 'request' | 'preRequestScript' | 'testScript' | 'variables' | 'suite' | 'plan' | 'rules'
  lines: DiffLine[]
  added: number
  removed: number
}

export interface ChangeCard {
  id: number
  kind: 'change' | 'create-request' | 'create-folder' | 'move' | 'delete' | 'variables'
    | 'create-suite' | 'change-suite' | 'create-plan' | 'change-plan'
  /** A line under the title, e.g. where a request moves. */
  detail?: string
  /** The in-app assistant, or the name an external MCP client gave. */
  client: string
  requestName: string
  collectionName: string
  /** The script version changed, when the request has versions. */
  version?: string
  newVersion?: boolean
  sections: ChangeSection[]
  status: ChangeStatus
  /** Settles a pending card: true applies it. */
  decide?: (apply: boolean) => void
  /** Reverts an applied change; resolves to an error message, or null when it worked. */
  undo?: () => Promise<string | null>
}

export const IN_APP_CLIENT = 'orpheus-assistant'

let nextId = 1

export const changeCards = reactive<ChangeCard[]>([])

/** Adds a card and returns its reactive form, which later updates must go through. */
export function addChangeCard(card: Omit<ChangeCard, 'id'>): ChangeCard {
  changeCards.push({ ...card, id: nextId++ })
  return changeCards[changeCards.length - 1]
}
