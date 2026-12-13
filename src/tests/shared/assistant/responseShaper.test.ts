import { describe, expect, it } from 'vitest'
import type { ApiResponse } from '@shared/api/apiRequestRunner'
import { Sanitizer } from '@shared/assistant/sanitizer'
import {
  BodyStore,
  inferShape,
  INLINE_BODY_LIMIT,
  readBody,
  selectJsonPath,
  shapeResponse,
  type ShapedBody,
  type StoredBodyPreview,
} from '@shared/assistant/responseShaper'

/** A body the test expects to be stored, not inlined. */
function stored(body: ShapedBody | undefined): StoredBodyPreview {
  if (!body || !('handle' in body)) throw new Error('expected a stored body')
  return body
}

const SECRET = 'tok-very-secret-123'
const sanitizer = new Sanitizer([{ name: 'apiToken', value: SECRET }])

function response(overrides: Partial<ApiResponse>): ApiResponse {
  return { success: true, status: 200, statusText: 'OK', headers: { 'Content-Type': 'application/json' }, ...overrides } as ApiResponse
}

function largeList(): unknown {
  return Array.from({ length: 400 }, (_, i) => ({ id: i, name: `item ${i}`, token: SECRET, tags: ['a', 'b'] }))
}

describe('shapeResponse', () => {
  it('inlines a small JSON body, sanitized', () => {
    const store = new BodyStore()
    const shaped = shapeResponse(response({
      data: { id: 1, password: 'hunter2', note: `uses ${SECRET}` },
      bodySizeBytes: 64,
      durationMs: 12.6,
      timingMs: { dns: 1, tcp: 2, total: 12.6, label: 'x' } as any,
    }), sanitizer, store)
    expect(shaped).toMatchSnapshot()
  })

  it('stores a large JSON body and returns its shape and a preview', () => {
    const store = new BodyStore()
    const shaped = shapeResponse(response({ data: largeList() }), sanitizer, store)
    expect(stored(shaped.body).truncated).toBe(true)
    expect(stored(shaped.body).handle).toBe('body_1')
    expect(shaped.body).toMatchSnapshot()
  })

  it('inlines small text and stores large text', () => {
    const store = new BodyStore()
    const headers = { 'content-type': 'text/plain' }
    expect(shapeResponse(response({ headers, data: `hello ${SECRET}` }), sanitizer, store).body).toMatchSnapshot()
    const large = shapeResponse(response({ headers, data: 'x'.repeat(INLINE_BODY_LIMIT + 10) }), sanitizer, store).body
    expect(stored(large).truncated).toBe(true)
    expect(String(stored(large).preview).length).toBeLessThan(2100)
  })

  it('describes a binary body without its content', () => {
    const shaped = shapeResponse(response({ data: 'AAEC', bodyIsBase64: true, bodySizeBytes: 3, headers: { 'Content-Type': 'image/png' } }), sanitizer, new BodyStore())
    expect(shaped.body).toEqual({ kind: 'binary', contentType: 'image/png', bytes: 3 })
  })

  it('leaves the body out when there is none', () => {
    expect(shapeResponse(response({ data: '' }), sanitizer, new BodyStore()).body).toBeUndefined()
  })

  it('carries tests, script logs, errors and redirects, sanitized and capped', () => {
    const logs = Array.from({ length: 55 }, (_, i) => (i === 0 ? `token ${SECRET}` : `line ${i}`))
    logs[1] = 'y'.repeat(600)
    const shaped = shapeResponse(response({
      success: false,
      error: `failed with ${SECRET}`,
      redirectChain: [`https://a.example.com/?token=${SECRET}`, 'https://b.example.com/'],
      preRequestScriptResult: { success: true, logs: logs.slice(0, 30), tests: [] } as any,
      testScriptResult: {
        success: false, error: `boom ${SECRET}`, logs: logs.slice(30),
        tests: [{ name: `has ${SECRET}`, passed: false, error: 'expected 1' }, { name: 'ok', passed: true }],
      } as any,
    }), sanitizer, new BodyStore())
    expect(shaped).toMatchSnapshot()
  })
})

describe('readBody', () => {
  const store = new BodyStore()
  const handle = stored(shapeResponse(response({ data: largeList() }), sanitizer, store).body).handle

  it('selects a JSON path, sanitized', () => {
    expect(readBody({ handle, jsonPath: '$[2]' }, sanitizer, store)).toMatchSnapshot()
  })

  it('reads a slice of the sanitized text', () => {
    const result = readBody({ handle, offset: 10, length: 120 }, sanitizer, store)
    expect(result).toMatchSnapshot()
  })

  it('rejects an unknown handle, and a path on text', () => {
    expect(() => readBody({ handle: 'body_99' }, sanitizer, store)).toThrowErrorMatchingSnapshot()
    const textStore = new BodyStore()
    const textHandle = stored(shapeResponse(response({ headers: {}, data: 'z'.repeat(INLINE_BODY_LIMIT + 1) }), sanitizer, textStore).body).handle
    expect(() => readBody({ handle: textHandle, jsonPath: '$' }, sanitizer, textStore)).toThrowErrorMatchingSnapshot()
  })
})

describe('selectJsonPath', () => {
  const value = { items: [{ id: 'a', 'odd key': 1 }], count: 1 }

  it.each([
    ['$', value],
    ['$.count', 1],
    ['$.items[0].id', 'a'],
    ['$.items[0]["odd key"]', 1],
    ["$.items[0]['odd key']", 1],
  ])('resolves %s', (path, expected) => {
    expect(selectJsonPath(value, path)).toEqual(expected)
  })

  it.each(['items', '$.missing', '$.items[3]', '$..x'])('rejects %s', path => {
    expect(() => selectJsonPath(value, path)).toThrowErrorMatchingSnapshot()
  })
})

describe('inferShape', () => {
  it('describes nested values without their content', () => {
    expect(inferShape({ id: 1, name: 'x', ok: true, none: null, list: [{ a: 1 }, { a: 2, b: 'x' }], empty: [] })).toMatchSnapshot()
  })
})
