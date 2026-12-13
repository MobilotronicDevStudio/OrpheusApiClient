import { describe, expect, it } from 'vitest'
import type { ExplorationResult } from '@shared/types/explorationTypes'
import { ExplorationResults } from '@/ui/workspace/explorationResults'
import { ExplorationView } from '@/ui/workspace/explorationView'

const result = (calls: number, durationMs: number): ExplorationResult => ({
  suiteId: 's', suiteName: 'Money', collectionName: 'Bank', seed: 1, outcome: 'passed',
  calls, sequences: 1, rulesChecked: calls, durationMs, replayed: [],
})

describe('ExplorationResults', () => {
  it('counts the rate and the time left while exploring', () => {
    const results = new ExplorationResults()
    expect(results.started).toBe(false)
    results.begin(false, 1_000)
    expect([results.running, results.callsPerSecond(1_000), results.remainingMs(2_000)]).toEqual([true, null, null])

    results.update({ phase: 'exploring', calls: 100, budget: 500, sequences: 5, rulesChecked: 100 })
    expect(results.callsPerSecond(3_000)).toBe(50)
    expect(results.remainingMs(3_000)).toBe(8_000)
    results.update({ phase: 'shrinking', calls: 120, budget: 500, sequences: 6, rulesChecked: 120 })
    expect(results.remainingMs(3_000)).toBeNull()
  })

  it('ignores progress once ended, and estimates the next run from the last', () => {
    const results = new ExplorationResults()
    results.begin(false)
    results.markStopping()
    expect(results.stopping).toBe(true)
    results.end(result(400, 2_000))
    expect([results.status, results.stopping, results.lastRate]).toEqual(['done', false, 200])
    results.update({ phase: 'exploring', calls: 1, budget: 1, sequences: 1, rulesChecked: 1 })
    expect(results.progress).toBeNull()
    results.markStopping()
    expect(results.stopping).toBe(false)

    results.begin(true)
    expect([results.result, results.lastRate, results.replayOnly]).toEqual([null, null, true])
    results.fail('gone')
    expect([results.status, results.error]).toEqual(['failed', 'gone'])
  })
})

describe('ExplorationView', () => {
  it('words durations the way an estimate reads', () => {
    expect([850, 12_400, 185_000, 5_400_000].map(ExplorationView.formatDuration)).toEqual(['850 ms', '12 s', '3 min', '1.5 h'])
  })

  it('shows values on one short line, and bodies in full', () => {
    expect(ExplorationView.valueText('A')).toBe('"A"')
    expect(ExplorationView.valueText(0.005)).toBe('0.005')
    expect(ExplorationView.valueText(undefined)).toBe('undefined')
    expect(ExplorationView.valueText('x'.repeat(100))).toHaveLength(61)
    expect(ExplorationView.dataText({ a: 1 })).toBe('{\n  "a": 1\n}')
    expect(ExplorationView.dataText('plain')).toBe('plain')
    expect(ExplorationView.dataText('\n\n  <html>\n')).toBe('<html>')
  })

  it("names an HTML error page by its title, and nothing else", () => {
    expect(ExplorationView.htmlTitle('<!-- x -->\n<html>\n<head><title>\n  ParaBank | Error </title></head></html>')).toBe('ParaBank | Error')
    expect(ExplorationView.htmlTitle('<html><body>no title</body></html>')).toBeNull()
    expect(ExplorationView.htmlTitle('<title>Not a page</title>')).toBeNull()
    expect(ExplorationView.htmlTitle({ title: 'x' })).toBeNull()
  })

  it('colours a status as the trace shows it', () => {
    expect([200, 404, 500, 0].map(status => ExplorationView.statusType({ status }))).toEqual(['success', 'warning', 'error', 'error'])
    expect(ExplorationView.statusType({ status: 200, error: 'blocked' })).toBe('error')
  })
})
