import { describe, expect, it } from 'vitest'
import { reactive } from 'vue'
import { ApiCollection, ApiCollectionFolder } from '@shared/models/api/apiCollection'
import { TreeNodeKeys } from '@/ui/workspace/treeNodeKeys'

describe('TreeNodeKeys', () => {
  it('keeps a folder its key when a folder above it is deleted or moved', () => {
    const collection = new ApiCollection('Shop', '', 'col-shop')
    collection.Folders = ['Orders', 'Customers', 'Checkout'].map(name => new ApiCollectionFolder(name))
    const keys = new TreeNodeKeys()
    const keyOf = (name: string) => keys.keyOf('folder', collection.Folders.find(f => f.Name === name)!)
    const customers = keyOf('Customers')
    const checkout = keyOf('Checkout')

    collection.Folders.splice(0, 1)
    expect(keyOf('Customers')).toBe(customers)
    collection.Folders.reverse()
    expect(keyOf('Customers')).toBe(customers)
    expect(keyOf('Checkout')).toBe(checkout)
  })

  it('gives every item its own key, the same through a reactive proxy', () => {
    const keys = new TreeNodeKeys()
    const folder = new ApiCollectionFolder('Orders')
    const twin = new ApiCollectionFolder('Orders')
    expect(keys.keyOf('folder', folder)).not.toBe(keys.keyOf('folder', twin))
    expect(keys.keyOf('folder', reactive(folder))).toBe(keys.keyOf('folder', folder))
  })
})
