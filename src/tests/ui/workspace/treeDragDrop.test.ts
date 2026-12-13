import { describe, expect, it } from 'vitest'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { ApiRequest } from '@shared/models/api/apiRequest'
import { TreeDragDrop } from '@/ui/workspace/treeDragDrop'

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
 * a, b
 * Orders/ list, Archive/ old
 * Users/
 */
function setup() {
  const [a, b, list, old] = ['a', 'b', 'list', 'old'].map(request)
  const archive = folder('Archive', [old])
  const orders = folder('Orders', [list], [archive])
  const users = folder('Users')
  const collection = new ApiCollection('Shop', '', 'col-shop')
  collection.Requests = [a, b]
  collection.Folders = [orders, users]
  let moves = 0
  const dragDrop = new TreeDragDrop({ collection: () => collection, onMoved: () => moves++ })
  const names = (list: { Name: string }[]) => list.map(item => item.Name)
  return { collection, a, b, list, old, orders, archive, users, dragDrop, names, moves: () => moves }
}

const node = (item: ApiRequest | ApiCollectionFolder) => ({ type: item instanceof ApiRequest ? 'request' : 'folder', data: item })

describe('TreeDragDrop', () => {
  it('lets nothing drop inside a request', () => {
    const { a, b, dragDrop } = setup()
    dragDrop.start({ node: node(a) })
    expect(dragDrop.allowDrop({ dropPosition: 'inside', node: node(b) })).toBe(false)
    expect(dragDrop.allowDrop({ dropPosition: 'after', node: node(b) })).toBe(true)
  })

  it('refuses a folder dropped into itself or a folder of its own', () => {
    const { orders, archive, users, dragDrop } = setup()
    dragDrop.start({ node: node(orders) })
    expect(dragDrop.allowDrop({ dropPosition: 'inside', node: node(archive) })).toBe(false)
    expect(dragDrop.allowDrop({ dropPosition: 'before', node: node(orders) })).toBe(false)
    expect(dragDrop.allowDrop({ dropPosition: 'inside', node: node(users) })).toBe(true)
  })

  it('moves a request within its list', () => {
    const { collection, a, b, dragDrop, names, moves } = setup()
    dragDrop.drop({ node: node(b), dragNode: node(a), dropPosition: 'after' })
    expect(names(collection.Requests)).toEqual(['b', 'a'])
    dragDrop.drop({ node: node(b), dragNode: node(a), dropPosition: 'before' })
    expect(names(collection.Requests)).toEqual(['a', 'b'])
    expect(moves()).toBe(2)
  })

  it('moves a request into a folder, after what it holds', () => {
    const { collection, a, orders, dragDrop, names } = setup()
    dragDrop.drop({ node: node(orders), dragNode: node(a), dropPosition: 'inside' })
    expect(names(collection.Requests)).toEqual(['b'])
    expect(names(orders.Requests)).toEqual(['list', 'a'])
  })

  it('moves a request next to one in another folder', () => {
    const { orders, archive, list, old, dragDrop, names } = setup()
    dragDrop.drop({ node: node(old), dragNode: node(list), dropPosition: 'before' })
    expect(names(orders.Requests)).toEqual([])
    expect(names(archive.Requests)).toEqual(['list', 'old'])
  })

  it('moves a folder out to the collection root', () => {
    const { collection, orders, archive, users, dragDrop, names } = setup()
    dragDrop.drop({ node: node(users), dragNode: node(archive), dropPosition: 'after' })
    expect(names(collection.Folders)).toEqual(['Orders', 'Users', 'Archive'])
    expect(orders.Folders).toEqual([])
  })

  it('does nothing for an item that is not in the collection', () => {
    const { collection, b, dragDrop, names, moves } = setup()
    dragDrop.drop({ node: node(b), dragNode: node(request('stray')), dropPosition: 'after' })
    expect(names(collection.Requests)).toEqual(['a', 'b'])
    expect(moves()).toBe(0)
  })
})
