/**
 * A deliberately small markdown renderer for assistant replies.
 *
 * Replies can quote API responses, which are attacker-controllable, so the
 * rules are: escape all HTML first, then add only a fixed set of tags with no
 * attributes taken from the text. Links are shown as text plus URL and never
 * become anchors; clicking one would navigate the Electron window away from
 * the app.
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderInline(escaped: string): string {
  const codeSpans: string[] = []
  let text = escaped.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    codeSpans.push(`<code>${code}</code>`)
    return `\u0000${codeSpans.length - 1}\u0000`
  })

  text = text
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    // *italic*: the text must hug the asterisks, so "2 * 3 * 4" stays arithmetic.
    .replace(/(^|[\s(])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?=[\s.,;:!?)]|$)/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s.,;:!?)]|$)/g, '$1<em>$2</em>')
    // [label](url): kept as readable text; never an anchor.
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, '$1 ($2)')

  return text.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codeSpans[Number(i)])
}

interface ListEntry {
  indent: number
  ordered: boolean
  text: string
}

/**
 * Builds one list starting at `start`, nesting deeper-indented entries inside
 * the item above them, the way models write nested lists.
 */
function buildList(entries: ListEntry[], start: number): { html: string; next: number } {
  const base = entries[start].indent
  const ordered = entries[start].ordered
  const tag = ordered ? 'ol' : 'ul'
  let html = `<${tag}>`
  let i = start

  while (i < entries.length && entries[i].indent >= base) {
    const entry = entries[i]
    if (entry.indent > base) {
      // Indented deeper with no item above it at this level: nest it anyway.
      const nested = buildList(entries, i)
      html += `<li>${nested.html}</li>`
      i = nested.next
      continue
    }
    // A different list type at the same depth starts a new list.
    if (entry.ordered !== ordered) break

    html += `<li>${renderInline(escapeHtml(entry.text))}`
    i++
    if (i < entries.length && entries[i].indent > base) {
      const nested = buildList(entries, i)
      html += nested.html
      i = nested.next
    }
    html += '</li>'
  }

  return { html: `${html}</${tag}>`, next: i }
}

/** Leading whitespace width, counting a tab as four spaces. */
function indentOf(line: string): number {
  const lead = /^[ \t]*/.exec(line)![0]
  return lead.replace(/\t/g, '    ').length
}

/**
 * Renders markdown to HTML that is safe to insert with `v-html`.
 *
 * Supports fenced code blocks, headings, nested bullet and numbered lists,
 * paragraphs, inline code, bold, italic and link text.
 */
export function renderMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let paragraph: string[] = []
  let list: ListEntry[] = []

  const flushParagraph = () => {
    if (paragraph.length) out.push(`<p>${paragraph.map(l => renderInline(escapeHtml(l))).join('<br>')}</p>`)
    paragraph = []
  }
  const flushList = () => {
    let i = 0
    while (i < list.length) {
      const built = buildList(list, i)
      out.push(built.html)
      i = built.next
    }
    list = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    if (/^\s*```/.test(line)) {
      flushParagraph()
      flushList()
      const code: string[] = []
      i++
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++])
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`)
      continue
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    if (heading) {
      flushParagraph()
      flushList()
      // Headings inside a narrow chat read better small: h4 at most.
      const level = Math.min(6, heading[1].length + 3)
      out.push(`<h${level}>${renderInline(escapeHtml(heading[2]))}</h${level}>`)
      continue
    }

    const bullet = /^\s*[-*]\s+(.*)$/.exec(line)
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (bullet || numbered) {
      flushParagraph()
      list.push({ indent: indentOf(line), ordered: !bullet, text: (bullet ?? numbered)![1] })
      continue
    }

    if (!line.trim()) {
      flushParagraph()
      // A blank line between items keeps the list going ("loose" lists), so
      // numbering continues instead of restarting at 1.
      const next = lines.slice(i + 1).find(l => l.trim())
      if (!(list.length && next && /^\s*([-*]|\d+[.)])\s+/.test(next))) flushList()
      continue
    }

    flushList()
    paragraph.push(line)
  }

  flushParagraph()
  flushList()
  return out.join('')
}
