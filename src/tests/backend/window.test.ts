/** Showing the window, closing and quitting, which wait for the renderer's word, and the menu on each system. */
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Appearance } from '@/backend/appearance'
import { MainWindow } from '@/backend/window'

type Template = Electron.MenuItemConstructorOptions[]

const electron = vi.hoisted(() => ({ quit: vi.fn(), template: undefined as unknown, windows: [] as unknown[] }))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class BrowserWindow extends EventEmitter {
    destroyed = false
    visible = false
    webContents = Object.assign(new EventEmitter(), { send: vi.fn(), reload: vi.fn(), toggleDevTools: vi.fn() })

    constructor() {
      super()
      electron.windows.push(this)
    }

    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    show() { this.visible = true }
    loadFile() {}
    loadURL() {}

    close() {
      let prevented = false
      this.emit('close', { preventDefault: () => { prevented = true } })
      if (prevented) return
      this.destroyed = true
      this.emit('closed')
    }
  }
  return {
    BrowserWindow,
    app: { quit: electron.quit },
    Menu: { buildFromTemplate: (template: unknown) => { electron.template = template }, setApplicationMenu: () => {} },
    session: { defaultSession: { webRequest: { onHeadersReceived: () => {} } } },
  }
})

const platform = process.platform
const setPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value })

let main: MainWindow

/** Quits as Electron does: every window is asked to close, and one that refuses stops it. */
function quit() {
  main.beginQuit()
  browserWindow().close()
}

const browserWindow = () => electron.windows.at(-1) as EventEmitter & { visible: boolean; webContents: EventEmitter; close(): void }

beforeEach(() => {
  electron.quit.mockReset()
  electron.windows.length = 0
  main = new MainWindow({ theme: 'system', windowBackground: '#000', set: () => {} } as unknown as Appearance)
  main.open()
})

afterEach(() => {
  main.resolveClose(false)
  setPlatform(platform)
})

describe('showing the window', () => {
  const openOn = (system: NodeJS.Platform) => {
    setPlatform(system)
    main.open()
    return browserWindow()
  }

  it('waits until the window is ready', () => {
    const window = openOn('win32')
    window.webContents.emit('did-finish-load')
    expect(window.visible).toBe(false)

    window.emit('ready-to-show')
    expect(window.visible).toBe(true)
  })

  it('shows a loaded window on Linux, where Wayland may never report it ready', () => {
    const window = openOn('linux')
    expect(window.visible).toBe(false)

    window.webContents.emit('did-finish-load')
    expect(window.visible).toBe(true)
  })
})

describe('closing the window', () => {
  it('waits for the renderer, then closes without quitting', () => {
    browserWindow().close()
    expect(main.isOpen).toBe(true)

    main.resolveClose(true)
    expect(main.isOpen).toBe(false)
    expect(electron.quit).not.toHaveBeenCalled()
  })

  it('carries on quitting once the renderer agrees', () => {
    electron.quit.mockImplementation(quit)
    quit()
    expect(main.isOpen).toBe(true)

    main.resolveClose(true)
    expect(electron.quit).toHaveBeenCalledOnce()
    expect(main.isOpen).toBe(false)
  })

  it('forgets about quitting when the user keeps their unsaved work', () => {
    quit()
    main.resolveClose(false)
    expect(main.isOpen).toBe(true)

    browserWindow().close()
    main.resolveClose(true)
    expect(main.isOpen).toBe(false)
    expect(electron.quit).not.toHaveBeenCalled()
  })
})

describe('the menu', () => {
  const menuOn = (system: NodeJS.Platform) => {
    setPlatform(system)
    main.open()
    return (electron.template as Template).map(item => item.role ?? item.label)
  }

  it('has the app and Edit menus a Mac needs for quitting and the clipboard', () => {
    expect(menuOn('darwin')).toEqual(['appMenu', 'editMenu', 'View', 'Settings'])
  })

  it('keeps the File menu elsewhere', () => {
    expect(menuOn('win32')).toEqual(['File', 'View', 'Settings'])
    expect(menuOn('linux')).toEqual(['File', 'View', 'Settings'])
  })
})
