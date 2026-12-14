import { describe, expect, it } from 'vitest'
import type { CollectionRunProgress, CollectionRunResult, RequestRunResult } from '@shared/types/collectionRunTypes'
import { RunResults } from '@/ui/workspace/runResults'

function result(index: number, init: Partial<RequestRunResult> = {}): RequestRunResult {
  return {
    index,
    requestName: `r${index}`,
    folderPath: ['Orders', 'Archive'],
    response: { status: 200, statusText: 'OK', headers: {}, data: null, success: true },
    durationMs: 12,
    skipped: false,
    ...init
  } as RequestRunResult
}

function finished(results: RequestRunResult[], init: Partial<CollectionRunResult> = {}): CollectionRunResult {
  return {
    collectionName: 'Shop: API/v1',
    mode: 'serial',
    totalRequests: results.length,
    passed: results.filter(r => r.response.success && !r.skipped).length,
    failed: results.filter(r => !r.response.success && !r.skipped).length,
    skipped: results.filter(r => r.skipped).length,
    totalDurationMs: 1234,
    results,
    ...init
  } as CollectionRunResult
}

const progress = (completedIndex: number, success: boolean): CollectionRunProgress => ({
  completedIndex, requestName: `r${completedIndex}`, success, status: success ? 200 : 500, durationMs: 5,
  folderPath: [], iteration: 0, statusText: '', tests: [],
  progress: { completed: completedIndex + 1, total: 4, passed: success ? 1 : 0, failed: success ? 0 : 1, skipped: 0 }
} as CollectionRunProgress)

describe('RunResults', () => {
  it('streams rows in while the run is in flight', () => {
    const run = new RunResults()
    run.begin(4)
    expect(run.running).toBe(true)
    expect(run.counts.total).toBe(4)
    run.add(progress(0, true))
    run.add(progress(1, false))
    expect(run.rows.map(row => row.key)).toEqual(['live-0', 'live-1'])
    expect(run.percentage).toBe(50)
    expect(run.status).toBe('default')
    expect(run.hasDetail).toBe(false)
  })

  it('swaps the streamed rows for the full result when the run ends', () => {
    const run = new RunResults()
    run.begin(3)
    run.add(progress(0, true))
    run.end(finished([result(0), result(1, { response: { status: 500, success: false } as never }), result(2, { skipped: true, iteration: 1 })]))
    expect(run.running).toBe(false)
    expect(run.rows.map(row => [row.key, row.folderPath, row.status, row.skipped])).toEqual([
      ['r-0-0', 'Orders / Archive', 200, false],
      ['r-0-1', 'Orders / Archive', 500, false],
      ['r-1-2', 'Orders / Archive', 200, true],
    ])
    expect(run.counts).toEqual({ completed: 3, total: 3, passed: 1, failed: 1, skipped: 1 })
    expect(run.status).toBe('error')
    expect(run.hasDetail).toBe(true)
    expect(run.totalDurationMs).toBe(1234)
  })

  it('stops a failed run, keeping what streamed in', () => {
    const run = new RunResults()
    run.begin(2)
    run.add(progress(0, true))
    run.fail()
    expect(run.running).toBe(false)
    expect(run.started).toBe(true)
    expect(run.errored).toBe(true)
    expect(run.status).toBe('error')
    expect(run.rows).toHaveLength(1)
  })

  it('clears everything for a new opening', () => {
    const run = new RunResults()
    run.begin(1)
    run.end(finished([result(0)]))
    run.reset()
    expect(run.started).toBe(false)
    expect(run.errored).toBe(false)
    expect(run.finished).toBeNull()
    expect(run.rows).toEqual([])
    expect(run.percentage).toBe(0)
  })

  it('names report files after the collection and the time of export', () => {
    const now = new Date('2026-10-19T05:59:07.123Z')
    const run = finished([result(0)])
    expect(RunResults.reportFile(run, 'json', now).fileName).toBe('Shop_ API_v1-2026-10-19-05-59-07.json')
    expect(RunResults.reportFile(run, 'junit', now).fileName).toBe('Shop_ API_v1-2026-10-19-05-59-07.xml')
    expect(RunResults.reportFile(run, 'html', now).fileName).toBe('Shop_ API_v1-2026-10-19-05-59-07.html')
    expect(JSON.parse(RunResults.reportFile(run, 'json', now).content)).toBeTruthy()
    expect(RunResults.reportFile(run, 'junit', now).content).toContain('<testsuite')
  })

  it('names a plan run report after the plan too, and keeps each row\'s step', () => {
    const now = new Date('2026-10-19T05:59:07.123Z')
    const run = finished([result(0, { stepIndex: 2, repeat: 3 })], { planId: 'plan-1', planName: 'Smoke/night' })
    expect(RunResults.reportFile(run, 'json', now).fileName).toBe('Shop_ API_v1-Smoke_night-2026-10-19-05-59-07.json')
    const results = new RunResults()
    results.end(run)
    expect(results.rows.map(row => [row.stepIndex, row.repeat])).toEqual([[2, 3]])
  })

  it('formats durations', () => {
    expect([12.4, 999.6, 1000, 61234].map(RunResults.formatDuration)).toEqual(['12ms', '1000ms', '1.00s', '61.23s'])
  })
})
