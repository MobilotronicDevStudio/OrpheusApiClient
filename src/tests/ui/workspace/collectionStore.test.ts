/**
 * What the collection store writes and deletes, and when. The preload bridge
 * is faked: it records every call and answers as the main process does.
 */
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { CollectionStore, type CollectionFiles } from '@/ui/workspace/collectionStore'
import { ApiCollection } from '@shared/models/api/apiCollection'
import { IpcChannel } from '@shared/types/ipc'

/** A fake data folder: files by path, and every call made. */
function fakeFiles(initial: Record<string, string> = {}) {
  const disk = new Map(Object.entries(initial))
  const calls: string[] = []
  const files: CollectionFiles = {
    async invoke(channel: string, ...args: any[]) {
      switch (channel) {
        case IpcChannel.LOAD_COLLECTIONS_INDEX:
          calls.push('load index')
          return disk.get('index') ?? null
        case IpcChannel.LOAD_COLLECTION_BY_PATH:
          calls.push(`load ${args[0]}`)
          return disk.get(args[0]) ?? null
        case IpcChannel.SAVE_COLLECTION_TO_DISK: {
          const path = `managed/${args[0]}.json`
          calls.push(`write ${path}`)
          disk.set(path, args[1])
          return path
        }
        case IpcChannel.SAVE_JSON_FILE:
          calls.push(`write ${args[1]}`)
          disk.set(args[1], JSON.stringify(args[0]))
          return { success: true, filePath: args[1] }
        case IpcChannel.SAVE_COLLECTIONS_INDEX:
          calls.push('write index')
          disk.set('index', args[0])
          return true
        case IpcChannel.REMOVE_COLLECTION_FROM_DISK:
          calls.push(`delete ${args[0]}`)
          disk.delete(args[0])
          return true
        default:
          throw new Error(`unexpected ${channel}`)
      }
    },
  }
  return { files, disk, calls, index: () => JSON.parse(disk.get('index') ?? '[]') }
}

function collection(id: string, path?: string): ApiCollection {
  const c = new ApiCollection(`Name ${id}`, '', id)
  if (path) c.Path = path
  return c
}

/** Lets the store's watcher and the saves it starts finish. */
async function settle(): Promise<void> {
  await nextTick()
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function store(files: CollectionFiles, reportError = vi.fn()) {
  return new CollectionStore({ files, reportError })
}

describe('CollectionStore', () => {
  it('opens every collection the index lists, skipping missing files, then saves them all', async () => {
    const fake = fakeFiles({
      index: JSON.stringify([
        { id: 'a', name: 'A', filePath: 'mine/a.json' },
        { id: 'gone', name: 'Gone', filePath: 'mine/gone.json' },
        { id: 'b', name: 'B', filePath: 'mine/b.json' },
      ]),
      'mine/a.json': collection('a').toJSONString(),
      'mine/b.json': collection('old-id').toJSONString(),
    })
    const s = store(fake.files)
    await s.load()
    expect(s.collections.value.map(c => [c.Id, c.Path])).toEqual([['a', 'mine/a.json'], ['b', 'mine/b.json']])

    // Loading replaces the list, which saves everything and drops the missing entry.
    await settle()
    expect(fake.calls.slice(4)).toEqual(['write mine/a.json', 'write mine/b.json', 'write index'])
    expect(fake.index().map((e: any) => e.id)).toEqual(['a', 'b'])
  })

  it('adds a collection with no file to the managed folder and the index', async () => {
    const fake = fakeFiles()
    const s = store(fake.files)
    await s.add(collection('new'))
    expect(s.currentCollection.value?.Id).toBe('new')
    expect(fake.calls).toEqual(['write managed/new.json', 'write index'])
    expect(fake.index()).toEqual([{ id: 'new', name: 'Name new', filePath: 'managed/new.json' }])
  })

  it('keeps a collection where the user saved it', async () => {
    const fake = fakeFiles()
    const s = store(fake.files)
    await s.add(collection('mine', 'docs/mine.json'))
    expect(fake.calls).toEqual(['write docs/mine.json', 'write index'])
  })

  it('records a created collection in the index without writing it again', async () => {
    const fake = fakeFiles()
    const s = store(fake.files)
    await s.addCreated(collection('created', 'docs/created.json'))
    await s.addCreated(collection('unsaved'))
    expect(fake.calls).toEqual(['write index'])
    expect(fake.index().map((e: any) => e.id)).toEqual(['created'])
    expect(s.collections.value).toHaveLength(2)
  })

  it('deletes a closed collection\'s file and index entry, and saves the rest', async () => {
    const fake = fakeFiles()
    const s = store(fake.files)
    await s.add(collection('keep'))
    await s.add(collection('drop'))
    fake.calls.length = 0

    // The component passes the collections the store handed out.
    s.remove(s.collections.value[1])
    expect(s.currentCollection.value).toBeNull()
    await settle()
    expect(fake.calls).toEqual(['write managed/keep.json', 'delete managed/drop.json', 'write index'])
    expect(fake.index().map((e: any) => e.id)).toEqual(['keep'])
  })

  it('saves the current collection with the index, and any other on its own', async () => {
    const fake = fakeFiles()
    const s = store(fake.files)
    await s.add(collection('other'))
    await s.add(collection('current'))
    const [other, current] = s.collections.value
    fake.calls.length = 0

    await s.save(current)
    await s.save(other)
    expect(fake.calls).toEqual(['write managed/current.json', 'write index', 'write managed/other.json'])
  })

  it('skips saving the current collection while another save runs', async () => {
    const fake = fakeFiles()
    const s = store(fake.files)
    await s.add(collection('c'))
    fake.calls.length = 0

    await Promise.all([s.saveCurrent(), s.saveCurrent()])
    expect(fake.calls).toEqual(['write managed/c.json', 'write index'])
  })

  it('removes the file an edited collection moved away from', async () => {
    const fake = fakeFiles()
    const s = store(fake.files)
    const moved = collection('m', 'old/m.json')
    await s.add(moved)
    moved.Path = 'new/m.json'
    moved.Name = 'Renamed'
    fake.calls.length = 0

    await s.updated(moved, 'old/m.json')
    expect(fake.calls).toEqual(['delete old/m.json', 'write index'])
    expect(fake.index()).toEqual([{ id: 'm', name: 'Renamed', filePath: 'new/m.json' }])
  })

  it('reports a failed save and a failed load', async () => {
    const reportError = vi.fn()
    const failing: CollectionFiles = { invoke: async () => { throw new Error('disk gone') } }
    const s = store(failing, reportError)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await s.load()
    await s.add(collection('x'))
    expect(reportError.mock.calls.map(call => call[0])).toEqual(['load', 'save', 'save'])
    vi.restoreAllMocks()
  })

  it('stops saving on replacement once disposed', async () => {
    const fake = fakeFiles()
    const s = store(fake.files)
    s.dispose()
    s.collections.value = [collection('late')]
    await settle()
    expect(fake.calls).toEqual([])
  })
})
