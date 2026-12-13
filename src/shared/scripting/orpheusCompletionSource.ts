/**
 * Adapts the app's CompletionMap format into a CodeMirror CompletionSource.
 *
 * The CompletionMap keys are dot-path prefixes (e.g. "orpheus.", "orpheus.request.").
 * When the cursor sits after such a prefix (optionally followed by a partial token)
 * the matching completions are offered to CodeMirror's autocomplete engine.
 */

import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import type { CompletionMap } from './scriptCompletions'

function wordPathAt(text: string, pos: number): string {
    let start = pos
    while (start > 0 && /[a-zA-Z0-9_.]/.test(text[start - 1])) {
        start--
    }
    return text.slice(start, pos)
}

export function buildOrpheusCompletionSource(map: CompletionMap) {
    return function orpheusCompletionSource(ctx: CompletionContext): CompletionResult | null {
        const text = ctx.state.doc.toString()
        const pos = ctx.pos
        const wordPath = wordPathAt(text, pos)

        let matchedPrefix = ''
        let filter = ''

        const prefixes = Object.keys(map).sort((a, b) => b.length - a.length)
        for (const prefix of prefixes) {
            if (wordPath.startsWith(prefix)) {
                matchedPrefix = prefix
                filter = wordPath.slice(prefix.length)
                break
            }
            if (wordPath.endsWith('.') && wordPath === prefix) {
                matchedPrefix = prefix
                filter = ''
                break
            }
        }

        if (!matchedPrefix) return null

        const items = map[matchedPrefix]
        if (!items || items.length === 0) return null

        const from = pos - filter.length

        return {
            from,
            options: items.map(item => ({
                label: item.label,
                apply: item.insertText,
                detail: item.detail,
                info: item.documentation,
                type: item.insertText.endsWith('()') ? 'function' : 'property',
            })),
            filter: true,
        }
    }
}
