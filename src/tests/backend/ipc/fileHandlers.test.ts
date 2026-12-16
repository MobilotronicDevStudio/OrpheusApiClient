/**
 * What each file channel reads, writes, refuses and returns. Electron is
 * faked: handlers are captured, dialogs answer as each test says, and the
 * data folder is a fresh temporary directory.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IpcChannel } from '@shared/types/ipc'
import { DataFile } from '@/backend/storage/dataFile'
import { DataFolder } from '@/backend/storage/dataFolder'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const dialogs = {
  save: vi.fn<(options: { defaultPath?: string; filters?: unknown[] }) => Promise<{ canceled: boolean; filePath?: string }>>(),
  open: vi.fn<(options: { defaultPath?: string; filters?: unknown[] }) => Promise<{ canceled: boolean; filePaths: string[] }>>(),
}
let userData = ''

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  dialog: { showSaveDialog: (options: never) => dialogs.save(options), showOpenDialog: (options: never) => dialogs.open(options) },
}))

const { FileDialogs } = await import('@/backend/ipc/fileDialogs')
const { FileHandlers } = await import('@/backend/ipc/fileHandlers')

/** The handlers as a launch of the app makes them, on the same data folder each time. */
function launch(): void {
  const data = new DataFolder(dataDir())
  new FileHandlers(data, new FileDialogs(new DataFile(data, 'last-folder.json'))).register()
}

function invoke<T = unknown>(channel: IpcChannel, ...args: unknown[]): Promise<T> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`No handler for ${channel}`)
  return Promise.resolve(handler({}, ...args)) as Promise<T>
}

const dataDir = () => path.join(userData, 'data')
let outside = ''

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'orpheus-ipc-'))
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'orpheus-outside-'))
  handlers.clear()
  dialogs.save.mockReset()
  dialogs.open.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  launch()
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(userData, { recursive: true, force: true })
  fs.rmSync(outside, { recursive: true, force: true })
})

describe('collections on disk', () => {
  it('saves a collection under its id, with unsafe characters replaced', async () => {
    const saved = await invoke<string>(IpcChannel.SAVE_COLLECTION_TO_DISK, 'col/1:a', '{"Id":"x"}')
    expect(saved).toBe(path.join(dataDir(), 'collections', 'col_1_a.json'))
    expect(fs.readFileSync(saved, 'utf8')).toBe('{"Id":"x"}')
  })

  it('saves, loads and approves the paths in the collections index', async () => {
    const elsewhere = path.join(outside, 'mine.json')
    fs.writeFileSync(elsewhere, '{}')
    expect(await invoke(IpcChannel.LOAD_COLLECTIONS_INDEX)).toBeNull()
    expect(await invoke(IpcChannel.SAVE_COLLECTIONS_INDEX, JSON.stringify([{ filePath: elsewhere }]))).toBe(true)

    expect(await invoke(IpcChannel.REMOVE_COLLECTION_FROM_DISK, elsewhere)).toBe(false)
    expect(await invoke(IpcChannel.LOAD_COLLECTIONS_INDEX)).toBe(JSON.stringify([{ filePath: elsewhere }]))
    expect(await invoke(IpcChannel.REMOVE_COLLECTION_FROM_DISK, elsewhere)).toBe(true)
    expect(fs.existsSync(elsewhere)).toBe(false)
  })

  it('removes files inside the data folder, and refuses others', async () => {
    const inside = await invoke<string>(IpcChannel.SAVE_COLLECTION_TO_DISK, 'c1', '{}')
    expect(await invoke(IpcChannel.REMOVE_COLLECTION_FROM_DISK, inside)).toBe(true)
    expect(fs.existsSync(inside)).toBe(false)
    const stranger = path.join(outside, 'x.json')
    fs.writeFileSync(stranger, '{}')
    expect(await invoke(IpcChannel.REMOVE_COLLECTION_FROM_DISK, stranger)).toBe(false)
    expect(fs.existsSync(stranger)).toBe(true)
  })

  it('loads a collection by path, or null when it is missing', async () => {
    const file = path.join(outside, 'c.json')
    fs.writeFileSync(file, '{"a":1}')
    expect(await invoke(IpcChannel.LOAD_COLLECTION_BY_PATH, file)).toBe('{"a":1}')
    expect(await invoke(IpcChannel.LOAD_COLLECTION_BY_PATH, path.join(outside, 'none.json'))).toBeNull()
  })
})

describe('environments on disk', () => {
  it('has an empty index before one is saved', async () => {
    expect(await invoke(IpcChannel.GET_ENVIRONMENTS_INDEX)).toEqual({ paths: [], selectedId: null })
  })

  it('round-trips the index and reads a legacy array index', async () => {
    const index = { paths: ['a.json'], selectedId: 'env-1', byCollection: { c: 'env-1' } }
    expect(await invoke(IpcChannel.SAVE_ENVIRONMENTS_INDEX, index)).toBe(true)
    expect(await invoke(IpcChannel.GET_ENVIRONMENTS_INDEX)).toEqual(index)
    fs.writeFileSync(path.join(dataDir(), 'environments.json'), JSON.stringify(['x.json']))
    expect(await invoke(IpcChannel.GET_ENVIRONMENTS_INDEX)).toEqual({ paths: ['x.json'], selectedId: null })
  })

  it('falls back to an empty index when the file is unreadable', async () => {
    fs.mkdirSync(dataDir(), { recursive: true })
    fs.writeFileSync(path.join(dataDir(), 'environments.json'), '{broken')
    expect(await invoke(IpcChannel.GET_ENVIRONMENTS_INDEX)).toEqual({ paths: [], selectedId: null })
  })

  it('saves an environment by name and loads it with its path', async () => {
    const saved = await invoke<string>(IpcChannel.SAVE_ENVIRONMENT_TO_DISK, 'Dev: local', '{"Name":"Dev"}')
    expect(saved).toBe(path.join(dataDir(), 'environments', 'Dev_ local.json'))
    expect(await invoke(IpcChannel.LOAD_ENVIRONMENT_FROM_PATH, saved)).toEqual({ Name: 'Dev', Path: saved })
    expect(await invoke(IpcChannel.REMOVE_ENVIRONMENT_FROM_DISK, saved)).toBe(true)
    expect(await invoke(IpcChannel.LOAD_ENVIRONMENT_FROM_PATH, saved)).toBeNull()
  })
})

describe('app state files', () => {
  it.each([
    [IpcChannel.LOAD_GLOBALS, IpcChannel.SAVE_GLOBALS, 'globals.json'],
    [IpcChannel.LOAD_COOKIES, IpcChannel.SAVE_COOKIES, 'cookies.json'],
    [IpcChannel.LOAD_SESSION, IpcChannel.SAVE_SESSION, 'session.json'],
  ])('%s and %s use %s in the data folder', async (load, save, file) => {
    expect(await invoke(load)).toBeNull()
    expect(await invoke(save, '{"v":1}')).toBe(true)
    expect(fs.readFileSync(path.join(dataDir(), file), 'utf8')).toBe('{"v":1}')
    expect(await invoke(load)).toBe('{"v":1}')
  })
})

describe('dialogs', () => {
  it('writes JSON only to a path the user chose or the data folder', async () => {
    const stranger = path.join(outside, 'x.json')
    expect(await invoke(IpcChannel.SAVE_JSON_FILE, { a: 1 }, stranger)).toEqual({ success: false })
    expect(fs.existsSync(stranger)).toBe(false)

    dialogs.save.mockResolvedValue({ canceled: false, filePath: stranger })
    expect(await invoke(IpcChannel.SAVE_JSON_FILE, { a: 1 })).toEqual({ success: true, filePath: stranger })
    expect(JSON.parse(fs.readFileSync(stranger, 'utf8'))).toEqual({ a: 1 })
    // Chosen once, it may be written again without a dialog.
    expect(await invoke(IpcChannel.SAVE_JSON_FILE, { a: 2 }, stranger)).toEqual({ success: true, filePath: stranger })
  })

  it('approves a path chosen to save to later', async () => {
    const chosen = path.join(outside, 'later.json')
    dialogs.save.mockResolvedValue({ canceled: false, filePath: chosen })
    expect(await invoke(IpcChannel.CHOOSE_SAVE_PATH)).toEqual({ success: true, filePath: chosen })
    expect(await invoke(IpcChannel.SAVE_JSON_FILE, { b: 1 }, chosen)).toEqual({ success: true, filePath: chosen })
    dialogs.save.mockResolvedValue({ canceled: true })
    expect(await invoke(IpcChannel.CHOOSE_SAVE_PATH)).toEqual({ success: false })
  })

  it('saves a collection file where the user chooses, and trusts it', async () => {
    const chosen = path.join(outside, 'shared.json')
    dialogs.save.mockResolvedValue({ canceled: false, filePath: chosen })
    expect(await invoke(IpcChannel.SAVE_COLLECTION_FILE, 'Shop.json', '{"x":1}')).toBe(chosen)
    expect(dialogs.save.mock.calls[0][0]).toEqual({ defaultPath: 'Shop.json', filters: [{ name: 'JSON', extensions: ['json'] }] })
    expect(await invoke(IpcChannel.REMOVE_COLLECTION_FROM_DISK, chosen)).toBe(true)
  })

  it('starts in the folder last chosen from, also after a restart', async () => {
    const file = path.join(outside, 'c.json')
    fs.writeFileSync(file, '{}')
    dialogs.open.mockResolvedValue({ canceled: false, filePaths: [file] })
    dialogs.save.mockResolvedValue({ canceled: true })
    await invoke(IpcChannel.LOAD_JSON_FILE)
    expect(dialogs.open.mock.calls[0][0].defaultPath).toBeUndefined()

    launch()
    await invoke(IpcChannel.LOAD_JSON_FILE)
    await invoke(IpcChannel.SAVE_COLLECTION_FILE, 'Shop.json', '{}')
    await invoke(IpcChannel.CHOOSE_SAVE_PATH)
    expect(dialogs.open.mock.calls[1][0].defaultPath).toBe(outside)
    expect(dialogs.save.mock.calls.map(([options]) => options.defaultPath)).toEqual([path.join(outside, 'Shop.json'), outside])
  })

  it('ignores a last folder that is gone or unreadable', async () => {
    dialogs.save.mockResolvedValue({ canceled: true })
    fs.mkdirSync(dataDir(), { recursive: true })
    for (const text of [JSON.stringify({ folder: path.join(outside, 'gone') }), '{broken']) {
      fs.writeFileSync(path.join(dataDir(), 'last-folder.json'), text)
      await invoke(IpcChannel.SAVE_COLLECTION_FILE, 'Shop.json', '{}')
    }
    expect(dialogs.save.mock.calls.map(([options]) => options.defaultPath)).toEqual(['Shop.json', 'Shop.json'])
  })

  it('returns null when a dialog is cancelled', async () => {
    dialogs.save.mockResolvedValue({ canceled: true })
    dialogs.open.mockResolvedValue({ canceled: true, filePaths: [] })
    expect(await invoke(IpcChannel.SAVE_COLLECTION_FILE, 'a.json', '{}')).toBeNull()
    expect(await invoke(IpcChannel.SAVE_JSON_FILE, {})).toEqual({ success: false })
    expect(await invoke(IpcChannel.LOAD_COLLECTION_FILE)).toBeNull()
    expect(await invoke(IpcChannel.LOAD_JSON_FILE)).toBeNull()
    expect(await invoke(IpcChannel.OPEN_DATA_FILE)).toBeNull()
    expect(await invoke(IpcChannel.OPEN_IMPORT_FILE, 'postman')).toBeNull()
    expect(await invoke(IpcChannel.EXPORT_RUN_REPORT, 'r.json', '{}', 'json')).toBeNull()
    expect(await invoke(IpcChannel.EXPORT_COLLECTION_FILE, 'c.json', '{}', 'orpheus')).toBeNull()
    expect(await invoke(IpcChannel.SAVE_RESPONSE_BODY, 'b.bin', 'AA==', true)).toBeNull()
  })

  it('opens JSON for a collection or any JSON file, and null when it does not parse', async () => {
    const file = path.join(outside, 'c.json')
    fs.writeFileSync(file, '{"Name":"Shop"}')
    dialogs.open.mockResolvedValue({ canceled: false, filePaths: [file] })
    expect(await invoke(IpcChannel.LOAD_COLLECTION_FILE)).toEqual({ Name: 'Shop' })
    expect(await invoke(IpcChannel.LOAD_JSON_FILE)).toEqual({ Name: 'Shop' })
    fs.writeFileSync(file, 'not json')
    expect(await invoke(IpcChannel.LOAD_JSON_FILE)).toBeNull()
  })

  it('opens a data file or an import file with its extension', async () => {
    const file = path.join(outside, 'Rows.CSV')
    fs.writeFileSync(file, 'a,b\n1,2')
    dialogs.open.mockResolvedValue({ canceled: false, filePaths: [file] })
    expect(await invoke(IpcChannel.OPEN_DATA_FILE)).toEqual({ content: 'a,b\n1,2', extension: '.csv', fileName: 'Rows.CSV' })
    expect(await invoke(IpcChannel.OPEN_IMPORT_FILE, 'curl')).toEqual({ content: 'a,b\n1,2', extension: '.csv', fileName: 'Rows.CSV' })
    expect(dialogs.open.mock.calls.map(([{ defaultPath: _lastFolder, ...options }]) => options)).toMatchSnapshot()
  })

  it.each(['openapi', 'postman', 'curl', 'orpheus'])('offers the right file types to import %s', async format => {
    dialogs.open.mockResolvedValue({ canceled: true, filePaths: [] })
    await invoke(IpcChannel.OPEN_IMPORT_FILE, format)
    expect(dialogs.open.mock.calls[0][0]).toMatchSnapshot()
  })

  it.each(['postman-yaml', 'orpheus-yaml', 'postman-json', 'orpheus'])('exports a %s collection with its file type', async format => {
    const chosen = path.join(outside, `out-${format}`)
    dialogs.save.mockResolvedValue({ canceled: false, filePath: chosen })
    expect(await invoke(IpcChannel.EXPORT_COLLECTION_FILE, 'Shop', 'content', format)).toBe(chosen)
    expect(fs.readFileSync(chosen, 'utf8')).toBe('content')
    expect(dialogs.save.mock.calls[0][0]).toMatchSnapshot()
  })

  it.each(['json', 'html', 'junit', 'unknown'])('exports a %s run report with its file type', async format => {
    const chosen = path.join(outside, `report-${format}`)
    dialogs.save.mockResolvedValue({ canceled: false, filePath: chosen })
    expect(await invoke(IpcChannel.EXPORT_RUN_REPORT, 'report', 'body', format)).toBe(chosen)
    expect(dialogs.save.mock.calls[0][0]).toMatchSnapshot()
  })

  it('saves a response body as text, or as bytes when it is base64', async () => {
    const text = path.join(outside, 'body.txt')
    const binary = path.join(outside, 'body.bin')
    dialogs.save.mockResolvedValueOnce({ canceled: false, filePath: text }).mockResolvedValueOnce({ canceled: false, filePath: binary })
    expect(await invoke(IpcChannel.SAVE_RESPONSE_BODY, 'body.txt', 'héllo', false)).toBe(text)
    expect(await invoke(IpcChannel.SAVE_RESPONSE_BODY, 'body.bin', Buffer.from([0, 1, 255]).toString('base64'), true)).toBe(binary)
    expect(fs.readFileSync(text, 'utf8')).toBe('héllo')
    expect([...fs.readFileSync(binary)]).toEqual([0, 1, 255])
  })
})
