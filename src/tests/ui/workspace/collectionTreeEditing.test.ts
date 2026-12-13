/**
 * Editing the collection tree from the sidebar: where new folders and
 * requests go, what deleting clears, and that each change is saved. The
 * store's file layer and the tabs are faked.
 */
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { CollectionTreeEditing } from '@/ui/workspace/collectionTreeEditing'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'

function setup(saveFails = false) {
  const collection = new ApiCollection('Shop', '', 'col-shop')
  const folder = new ApiCollectionFolder('Orders')
  collection.Folders = [folder]
  const store = {
    currentCollection: ref<ApiCollection | null>(collection),
    saveCurrent: vi.fn(async () => { if (saveFails) throw new Error('disk full') }),
    addCreated: vi.fn(async () => {}),
    updated: vi.fn(async () => {}),
    remove: vi.fn(),
  }
  const view = { openRequest: vi.fn(), closePlansOf: vi.fn() }
  const showError = vi.fn()
  const persistSession = vi.fn()
  const tree = new CollectionTreeEditing({ store, view: () => view, persistSession, showError, t: (key, params) => `${key} ${JSON.stringify(params)}` })
  return { tree, collection, folder, store, view, showError, persistSession }
}

describe('CollectionTreeEditing', () => {
  it('adds a request to the folder it was asked for, opens it and saves', () => {
    const { tree, folder, store, view } = setup()
    tree.addRequest(folder)
    expect(tree.dialogs.request).toBe(true)

    const request = new ApiRequest()
    tree.requestCreated(request)
    expect(folder.Requests).toEqual([request])
    expect(view.openRequest).toHaveBeenCalledWith(request)
    expect(store.saveCurrent).toHaveBeenCalled()
    expect(tree.dialogs.request).toBe(false)
    expect(tree.editing.target).toBeNull()
  })

  it('adds a folder at the collection\'s top without a target', () => {
    const { tree, collection } = setup()
    tree.addFolder(null)
    const added = new ApiCollectionFolder('Users')
    tree.folderCreated(added)
    expect(collection.Folders.map(f => f.Name)).toEqual(['Orders', 'Users'])
    expect(tree.dialogs.createFolder).toBe(false)
  })

  it('clears the selection of what it deletes, and reports a failed save', async () => {
    const { tree, collection, folder, showError } = setup(true)
    tree.selectFolder(folder)
    tree.deleteFolder(folder)
    expect(collection.Folders).toEqual([])
    expect(tree.selection.folder).toBeNull()
    await vi.waitFor(() => expect(showError).toHaveBeenCalledWith(expect.stringContaining('folders.deleteError')))
  })

  it('closes a removed collection\'s plan and suite tabs, and selects nothing in it', () => {
    const { tree, collection, store, view } = setup()
    const request = new ApiRequest()
    tree.selectRequest(request)
    tree.deleteCollection(collection)
    expect(view.closePlansOf).toHaveBeenCalledWith(collection)
    expect(store.remove).toHaveBeenCalledWith(collection)
    expect(tree.selection.request).toBeNull()
  })
})
