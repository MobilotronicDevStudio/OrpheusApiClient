import { describe, expect, it } from 'vitest'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { CollectionTreeCommon } from '@shared/models/api/collectionTreeCommon'

function request(name: string): ApiRequest {
  const r = new ApiRequest()
  r.Name = name
  return r
}

function folder(name: string, requests: ApiRequest[] = [], folders: ApiCollectionFolder[] = []): ApiCollectionFolder {
  const f = new ApiCollectionFolder(name)
  f.Requests = requests
  f.Folders = folders
  return f
}

/**
 * Shop
 *   top
 *   Orders/
 *     list
 *     Archive/
 *       old
 *   Users/
 *     me
 */
function shop() {
  const top = request('top')
  const list = request('list')
  const old = request('old')
  const me = request('me')
  const archive = folder('Archive', [old])
  const orders = folder('Orders', [list], [archive])
  const users = folder('Users', [me])
  const collection = new ApiCollection('Shop', '', 'col-shop')
  collection.Requests = [top]
  collection.Folders = [orders, users]
  return { collection, top, list, old, me, orders, archive, users }
}

describe('CollectionTreeCommon', () => {
  it('lists requests depth-first, a container before its folders', () => {
    const { collection, top, list, old, me, orders } = shop()
    expect(CollectionTreeCommon.requestsUnder(collection)).toEqual([top, list, old, me])
    expect(CollectionTreeCommon.requestsUnder(orders)).toEqual([list, old])
  })

  it('counts requests at every depth', () => {
    const { collection, orders, users } = shop()
    expect(CollectionTreeCommon.countRequests(collection)).toBe(4)
    expect(CollectionTreeCommon.countRequests(orders)).toBe(2)
    expect(CollectionTreeCommon.countRequests(users)).toBe(1)
  })

  it('finds requests by identity, not by name', () => {
    const { collection, old } = shop()
    expect(CollectionTreeCommon.contains(collection, old)).toBe(true)
    expect(CollectionTreeCommon.contains(collection, request('old'))).toBe(false)
  })

  it('resolves a path of folder names', () => {
    const { collection, orders, archive } = shop()
    expect(CollectionTreeCommon.containerAt(collection, [])).toBe(collection)
    expect(CollectionTreeCommon.containerAt(collection, ['Orders'])).toBe(orders)
    expect(CollectionTreeCommon.containerAt(collection, ['Orders', 'Archive'])).toBe(archive)
    expect(CollectionTreeCommon.containerAt(collection, ['Orders', 'Missing'])).toBeNull()
  })

  it('takes the first folder when two share a name', () => {
    const { collection, orders } = shop()
    collection.Folders.push(folder('Orders'))
    expect(CollectionTreeCommon.containerAt(collection, ['Orders'])).toBe(orders)
  })

  it('locates a request with its container, path and index', () => {
    const { collection, top, old, archive } = shop()
    expect(CollectionTreeCommon.locate(collection, top)).toEqual({ container: collection, path: [], index: 0 })
    expect(CollectionTreeCommon.locate(collection, old)).toEqual({ container: archive, path: ['Orders', 'Archive'], index: 0 })
    expect(CollectionTreeCommon.locate(collection, request('stranger'))).toBeNull()
  })

  it('lists the folders above a request', () => {
    const { collection, top, old, orders, archive } = shop()
    expect(CollectionTreeCommon.foldersAbove(collection, old)).toEqual([orders, archive])
    expect(CollectionTreeCommon.foldersAbove(collection, top)).toEqual([])
    expect(CollectionTreeCommon.foldersAbove(collection, request('stranger'))).toEqual([])
  })

  it('names the path to a folder, the folder included', () => {
    const { collection, orders, archive } = shop()
    expect(CollectionTreeCommon.pathOf(collection, archive)).toEqual(['Orders', 'Archive'])
    expect(CollectionTreeCommon.pathOf(collection, orders)).toEqual(['Orders'])
    expect(CollectionTreeCommon.pathOf(collection, folder('Orders'))).toBeNull()
  })

  it('removes a request from wherever it sits', () => {
    const { collection, top, old, archive } = shop()
    expect(CollectionTreeCommon.removeRequest(collection, old)).toBe(true)
    expect(archive.Requests).toEqual([])
    expect(CollectionTreeCommon.removeRequest(collection, top)).toBe(true)
    expect(collection.Requests).toEqual([])
    expect(CollectionTreeCommon.removeRequest(collection, old)).toBe(false)
  })

  it('removes a folder with everything in it', () => {
    const { collection, orders, archive, users } = shop()
    expect(CollectionTreeCommon.removeFolder(collection, archive)).toBe(true)
    expect(orders.Folders).toEqual([])
    expect(CollectionTreeCommon.removeFolder(collection, users)).toBe(true)
    expect(collection.Folders).toEqual([orders])
    expect(CollectionTreeCommon.removeFolder(collection, users)).toBe(false)
  })
  it('finds what directly holds a request or a folder', () => {
    const { collection, top, old, archive, orders } = shop()
    expect(CollectionTreeCommon.parentOf(collection, top)).toBe(collection)
    expect(CollectionTreeCommon.parentOf(collection, old)).toBe(archive)
    expect(CollectionTreeCommon.parentOf(collection, archive)).toBe(orders)
    expect(CollectionTreeCommon.parentOf(collection, orders)).toBe(collection)
    expect(CollectionTreeCommon.parentOf(collection, request('elsewhere'))).toBeNull()
  })

  it('knows whether a folder sits within another', () => {
    const { orders, archive, users } = shop()
    expect(CollectionTreeCommon.isWithin(orders, archive)).toBe(true)
    expect(CollectionTreeCommon.isWithin(orders, orders)).toBe(true)
    expect(CollectionTreeCommon.isWithin(archive, orders)).toBe(false)
    expect(CollectionTreeCommon.isWithin(orders, users)).toBe(false)
  })

  it('pairs each request with its folders, in the same order as requestsUnder', () => {
    const { collection, top, list, old, me, orders, archive, users } = shop()
    expect(CollectionTreeCommon.requestsWithAncestry(collection).map(entry => [entry.request, entry.folders]))
      .toEqual([[top, []], [list, [orders]], [old, [orders, archive]], [me, [users]]])
    expect(CollectionTreeCommon.requestsWithAncestry(archive, [orders, archive])).toEqual([{ request: old, folders: [orders, archive] }])
  })

  it('finds requests and folders by id, with what sits above them', () => {
    const { collection, old, orders, archive } = shop()
    expect(CollectionTreeCommon.findRequestById(collection, old.Id)).toEqual({ request: old, folders: [orders, archive] })
    expect(CollectionTreeCommon.findFolderById(collection, archive.Id)).toEqual({ folder: archive, ancestry: [orders] })
    expect(CollectionTreeCommon.findFolderById(collection, orders.Id)).toEqual({ folder: orders, ancestry: [] })
    expect(CollectionTreeCommon.findRequestById(collection, 'gone')).toBeNull()
    expect(CollectionTreeCommon.findFolderById(collection, old.Id)).toBeNull()
  })
})
