import { describe, expect, it } from 'vitest'
import { renderMarkdown } from '@/ui/assistant/markdown'

describe('renderMarkdown', () => {
  it('escapes HTML everywhere, so quoted responses cannot inject markup', () => {
    const hostile = '<img src=x onerror="alert(1)"> **<script>x</script>** `<b>` [a](javascript:alert(1))'
    const html = renderMarkdown(hostile)
    expect(html).not.toMatch(/<img|<script|<b>|<a\b|onerror="/)
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')
  })

  it('escapes code block contents', () => {
    expect(renderMarkdown('```html\n<div onclick="x">\n```')).toBe('<pre><code>&lt;div onclick=&quot;x&quot;&gt;</code></pre>')
  })

  it('never produces links: shows label and URL as text', () => {
    expect(renderMarkdown('See [the docs](https://example.com/x).')).toBe('<p>See the docs (https://example.com/x).</p>')
  })

  it('renders the supported formatting', () => {
    expect(renderMarkdown('## Result\nStatus **200** from `GET /orders`, _fast_.\n\n- one\n- two\n\n1. first\n2. second'))
      .toBe('<h5>Result</h5><p>Status <strong>200</strong> from <code>GET /orders</code>, <em>fast</em>.</p>' +
        '<ul><li>one</li><li>two</li></ul><ol><li>first</li><li>second</li></ol>')
  })

  it('nests indented list items, as models write them', () => {
    expect(renderMarkdown('- **API V2** (5 requests)\n  - *Breeds*\n    - `list breeds`\n  - *Facts*\n- **OAuth**'))
      .toBe('<ul><li><strong>API V2</strong> (5 requests)<ul><li><em>Breeds</em><ul><li><code>list breeds</code></li></ul></li>' +
        '<li><em>Facts</em></li></ul></li><li><strong>OAuth</strong></li></ul>')
  })

  it('nests a bullet list inside a numbered one', () => {
    expect(renderMarkdown('1. First\n   - detail\n2. Second'))
      .toBe('<ol><li>First<ul><li>detail</li></ul></li><li>Second</li></ol>')
  })

  it('renders *single asterisks* as italics without touching list markers or multiplication', () => {
    expect(renderMarkdown('An *important* point, 2 * 3 * 4.')).toBe('<p>An <em>important</em> point, 2 * 3 * 4.</p>')
  })

  it('keeps a list going across blank lines, so numbering continues', () => {
    expect(renderMarkdown('1. **API V2**\n   - Breeds\n\n2. **OAuth**\n\nDone.'))
      .toBe('<ol><li><strong>API V2</strong><ul><li>Breeds</li></ul></li><li><strong>OAuth</strong></li></ol><p>Done.</p>')
  })

  it('does not treat snake_case identifiers as italics', () => {
    expect(renderMarkdown('use access_token_ttl here')).toBe('<p>use access_token_ttl here</p>')
  })

  it('keeps bold markers inside code spans literal', () => {
    expect(renderMarkdown('`**not bold**`')).toBe('<p><code>**not bold**</code></p>')
  })
})
