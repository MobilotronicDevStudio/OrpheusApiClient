import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SplitPane } from '@/ui/workspace/splitPane'

type Listener = (event: { clientX: number; clientY: number }) => void
let listeners: Map<string, Listener>

function mousedown(clientX: number, clientY: number, width = 1005, height = 605) {
  const container = { getBoundingClientRect: () => ({ width, height }) }
  return { clientX, clientY, target: { closest: () => container } } as unknown as MouseEvent
}

function move(clientX: number, clientY: number): void {
  listeners.get('mousemove')!({ clientX, clientY })
}

beforeEach(() => {
  listeners = new Map()
  vi.stubGlobal('document', {
    body: { style: { cursor: '', userSelect: '' } },
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  })
})

afterEach(() => vi.unstubAllGlobals())

const pane = () => new SplitPane({ minWidth: 300, minHeight: 120, handleSize: 5 })

describe('SplitPane', () => {
  it('starts split equally', () => {
    expect([pane().leftPercent, pane().topPercent]).toEqual([50, 50])
  })

  it('drags the divider sideways, keeping each pane at its minimum width', () => {
    const split = pane()
    split.startResize(mousedown(500, 0), false)
    expect(document.body.style.cursor).toBe('col-resize')
    move(600, 0)
    expect(split.leftPercent).toBe(60)
    move(2000, 0)
    expect(split.leftPercent).toBe(70)
    move(-2000, 0)
    expect(split.leftPercent).toBe(30)
    listeners.get('mouseup')!({ clientX: 0, clientY: 0 })
    expect(listeners.size).toBe(0)
    expect(document.body.style.cursor).toBe('')
  })

  it('drags the divider up and down when stacked', () => {
    const split = pane()
    split.startResize(mousedown(0, 300), true)
    expect(document.body.style.cursor).toBe('row-resize')
    move(0, 360)
    expect(split.topPercent).toBe(60)
    expect(split.leftPercent).toBe(50)
    move(0, 5000)
    expect(split.topPercent).toBe(80)
  })

  it('lets a short stacked space keep the divider in the middle', () => {
    const split = pane()
    split.startResize(mousedown(0, 100, 1005, 205), true)
    move(0, 400)
    expect(split.topPercent).toBe(50)
  })

  it('splits the width equally again', () => {
    const split = pane()
    split.startResize(mousedown(500, 0), false)
    move(600, 0)
    split.resetWidth()
    expect(split.leftPercent).toBe(50)
  })
})
