/**
 * The approval prompt shown before the assistant runs anything.
 *
 * Phase 1 shows it as a dialog; the chat panel later replaces it with an
 * inline card. Whatever the presentation, the rule is the same: only an
 * explicit "Run" approves: closing, Escape, or clicking away all decline.
 */
import { h } from 'vue'
import type { useDialog } from 'naive-ui'

export interface ApprovalSummary {
  title: string
  rows: [label: string, value: string][]
  /** A sentence above the rows explaining why the user is asked. */
  note?: string
  /** Shown as an error-styled dialog: the egress guard's warnings. */
  danger?: boolean
}

export function askApproval(
  dialog: ReturnType<typeof useDialog>,
  summary: ApprovalSummary,
  labels: { run: string; deny: string }
): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const settle = (approved: boolean) => {
      if (settled) return
      settled = true
      resolve(approved)
    }

    const show = summary.danger ? dialog.error : dialog.warning
    show({
      title: summary.title,
      content: () => h('div', [
        summary.note ? h('p', { style: 'margin: 0 0 6px' }, summary.note) : null,
        h('dl', { class: 'assistant-approval' }, summary.rows.flatMap(([label, value]) => [
          h('dt', { style: 'opacity: 0.7; font-size: 12px; margin-top: 6px' }, label),
          h('dd', { style: 'margin: 0; font-family: var(--n-font-family-mono, monospace); word-break: break-all' }, value),
        ])),
      ]),
      positiveText: labels.run,
      negativeText: labels.deny,
      // For a warning, the safe choice is the prominent one.
      ...(summary.danger
        ? { positiveButtonProps: { type: 'error', secondary: true }, negativeButtonProps: { type: 'primary' } }
        : {}),
      // Approval must be deliberate: no mask-click or Escape shortcut to "yes".
      maskClosable: false,
      onPositiveClick: () => settle(true),
      onNegativeClick: () => settle(false),
      onClose: () => settle(false),
      onAfterLeave: () => settle(false),
    })
  })
}
