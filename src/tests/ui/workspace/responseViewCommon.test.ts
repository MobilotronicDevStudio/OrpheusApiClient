import { describe, expect, it } from 'vitest'
import type { ApiResponse } from '@shared/api/apiRequestRunner'
import { ResponseViewCommon } from '@/ui/workspace/responseViewCommon'

function response(init: Partial<ApiResponse>): ApiResponse {
  return { status: 200, statusText: 'OK', headers: {}, data: null, success: true, ...init } as ApiResponse
}

const json = (data: unknown, headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' }) => response({ data, headers })

describe('ResponseViewCommon', () => {
  it('reads the content type, lower case', () => {
    expect(ResponseViewCommon.contentTypeOf(response({ headers: { 'content-type': 'Application/JSON' } }))).toBe('application/json')
    expect(ResponseViewCommon.contentTypeOf(null)).toBe('')
  })

  it('picks the editor language from the content type', () => {
    expect(ResponseViewCommon.languageOf('application/problem+json')).toBe('json')
    expect(ResponseViewCommon.languageOf('text/xml')).toBe('xml')
    expect(ResponseViewCommon.languageOf('application/atom+xml')).toBe('xml')
    expect(ResponseViewCommon.languageOf('text/html')).toBe('text')
  })

  it('indents JSON, and shows anything else as it arrived', () => {
    expect(ResponseViewCommon.prettyBody(json('{"a":1}'), 'application/json')).toBe('{\n  "a": 1\n}')
    expect(ResponseViewCommon.prettyBody(json({ a: 1 }), 'application/json')).toBe('{\n  "a": 1\n}')
    expect(ResponseViewCommon.prettyBody(json('not json'), 'application/json')).toBe('not json')
    expect(ResponseViewCommon.prettyBody(json('{"a":1}'), 'text/plain')).toBe('{"a":1}')
    expect(ResponseViewCommon.rawBody(json({ a: 1 }))).toBe('{"a":1}')
    expect(ResponseViewCommon.rawBody(response({ data: undefined }))).toBe('')
  })

  it('tells parsed JSON, images and other binary apart', () => {
    expect(ResponseViewCommon.hasJsonBody(json({ a: 1 }))).toBe(true)
    expect(ResponseViewCommon.hasJsonBody(json('{"a":1}'))).toBe(false)
    const png = response({ data: 'iVBOR', bodyIsBase64: true, headers: { 'content-type': 'image/png' } })
    expect(ResponseViewCommon.isBinary(png, 'image/png')).toBe(false)
    expect(ResponseViewCommon.isBinary(png, 'application/pdf')).toBe(true)
    expect(ResponseViewCommon.imageDataUrl(png, 'image/png; q=1')).toBe('data:image/png;base64,iVBOR')
    expect(ResponseViewCommon.imageDataUrl(png, 'application/pdf')).toBe('')
  })

  it('sizes the body, preferring the count from the main process', () => {
    expect(ResponseViewCommon.bodySize(response({ data: 'héllo', bodySizeBytes: 9 }))).toBe(9)
    expect(ResponseViewCommon.bodySize(response({ data: 'héllo' }))).toBe(6)
    expect(ResponseViewCommon.bodySize(null)).toBe(0)
    expect([0, 1023, 1536, 5 * 1024 * 1024].map(ResponseViewCommon.formatSize)).toEqual(['0 B', '1023 B', '1.5 KB', '5.0 MB'])
  })

  it('names the saved file from Content-Disposition, else from the content type', () => {
    const named = (disposition: string) => ResponseViewCommon.suggestedFileName(response({ headers: { 'content-disposition': disposition } }), '')
    expect(named('attachment; filename="report.csv"')).toBe('report.csv')
    expect(named("attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf")).toBe('résumé.pdf')
    expect(named('attachment; filename=%E0%A4%A.txt')).toBe('%E0%A4%A.txt')
    expect(ResponseViewCommon.suggestedFileName(response({}), 'image/avif')).toBe('response.avif')
    expect(ResponseViewCommon.suggestedFileName(response({}), 'application/x-unknown')).toBe('response')
  })

  it('colours the status', () => {
    expect([200, 304, 404, 500, 0, 101].map(ResponseViewCommon.statusTone)).toEqual(['success', 'warning', 'error', 'error', 'error', 'default'])
  })

  it('lists the pre-request tests before the post-request ones', () => {
    const tests = ResponseViewCommon.testsOf(response({
      preRequestScriptResult: { tests: [{ name: 'pre', passed: true }] },
      testScriptResult: { tests: [{ name: 'post', passed: false }] },
    } as Partial<ApiResponse>))
    expect(tests.map(test => test.name)).toEqual(['pre', 'post'])
  })
})
