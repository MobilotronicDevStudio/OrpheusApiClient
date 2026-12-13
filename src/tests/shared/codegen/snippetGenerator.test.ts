import { describe, expect, it } from 'vitest'
import { generateSnippet, SNIPPET_TARGETS, type SnippetRequest } from '@shared/codegen/snippetGenerator'

const GET: SnippetRequest = {
  url: 'https://api.example.com/items?page=2',
  method: 'GET',
  headers: { Accept: 'application/json', ' ': 'dropped' },
}

const POST: SnippetRequest = {
  url: 'https://api.example.com/items',
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer abc' },
  body: `{"name":"Ada's \\"pet\\"","note":"line\nbreak"}`,
}

describe('generateSnippet', () => {
  it.each(SNIPPET_TARGETS.map(target => target.id))('writes a GET for %s', target => {
    expect(generateSnippet(GET, target)).toMatchSnapshot()
  })

  it.each(SNIPPET_TARGETS.map(target => target.id))('writes a POST with a body for %s', target => {
    expect(generateSnippet(POST, target)).toMatchSnapshot()
  })
})
