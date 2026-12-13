import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { LayoutPanels } from '@/ui/workspace/layoutPanels'

let storage: Map<string, string>
let listeners: Map<string, Set<() => void>>

function resizeWindow(width: number): void {
  ;(window as { innerWidth: number }).innerWidth = width
  for (const listener of listeners.get('resize') ?? []) listener()
}

beforeEach(() => {
  storage = new Map()
  listeners = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
  })
  vi.stubGlobal('window', {
    innerWidth: 1600,
    addEventListener: (type: string, listener: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(listener)
    },
    removeEventListener: (type: string, listener: () => void) => { listeners.get(type)?.delete(listener) },
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('LayoutPanels', () => {
  it('opens the console and closes the assistant the first time', () => {
    const panels = new LayoutPanels()
    expect(panels.consoleOpen).toBe(true)
    expect(panels.assistantCollapsed).toBe(true)
    expect(panels.assistantWidth).toBe(400)
  })

  it('opens the console and the assistant as they were left', async () => {
    const first = new LayoutPanels()
    first.consoleOpen = false
    first.openAssistant()
    await nextTick()
    expect(storage.get('orpheus.consoleOpen')).toBe('false')
    expect(storage.get('orpheus.assistantOpen')).toBe('true')

    const second = new LayoutPanels()
    expect(second.consoleOpen).toBe(false)
    expect(second.assistantCollapsed).toBe(false)
  })

  it('collapses the sidebar in a narrow window, counting the open assistant', async () => {
    const panels = new LayoutPanels()
    panels.start()
    expect(panels.sidebarCollapsed).toBe(false)

    resizeWindow(1000)
    expect(panels.sidebarCollapsed).toBe(true)
    resizeWindow(1400)
    expect(panels.sidebarCollapsed).toBe(false)

    // 1400 - 400 for the assistant leaves 1000, too narrow for the sidebar.
    panels.openAssistant()
    await nextTick()
    expect(panels.sidebarCollapsed).toBe(true)
    panels.dispose()
  })

  it('keeps the sidebar hidden when the user hid it with room to spare', async () => {
    const panels = new LayoutPanels()
    panels.start()
    panels.toggleSidebar()
    expect(panels.sidebarCollapsed).toBe(true)
    resizeWindow(1500)
    expect(panels.sidebarCollapsed).toBe(true)

    panels.showSidebar()
    expect(panels.sidebarCollapsed).toBe(false)
    resizeWindow(900)
    expect(panels.sidebarCollapsed).toBe(true)
    panels.dispose()
  })

  it('stops following the window once disposed', () => {
    const panels = new LayoutPanels()
    panels.start()
    panels.dispose()
    resizeWindow(800)
    expect(panels.sidebarCollapsed).toBe(false)
  })

  it('remembers the assistant width, within bounds', () => {
    const panels = new LayoutPanels()
    panels.nudgeAssistantWidth(24)
    expect(panels.assistantWidth).toBe(424)
    expect(storage.get('orpheus.assistantWidth')).toBe('424')
    panels.nudgeAssistantWidth(-500)
    expect(panels.assistantWidth).toBe(300)
    panels.resetAssistantWidth()
    expect(panels.assistantWidth).toBe(400)
    expect(new LayoutPanels().assistantWidth).toBe(400)
  })
})
