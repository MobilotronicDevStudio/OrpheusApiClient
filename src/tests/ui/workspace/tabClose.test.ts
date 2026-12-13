import { describe, expect, it } from 'vitest'
import { planTabClose } from '@/ui/workspace/tabClose'

const keys = ['a', 'b', 'c', 'd']
const closed = (plan: ReturnType<typeof planTabClose>) => (plan ? [...plan.close] : null)

describe('planTabClose', () => {
  it('closes the others, leaving the target active', () => {
    const plan = planTabClose('close-others', keys, 'b')
    expect(closed(plan)).toEqual(['a', 'c', 'd'])
    expect(plan?.activeAfter).toBe('b')
    expect(planTabClose('close-others', ['a'], 'a')).toBeNull()
  })

  it('closes the tabs to the left, making the target the first', () => {
    const plan = planTabClose('close-left', keys, 'c')
    expect(closed(plan)).toEqual(['a', 'b'])
    expect(plan?.activeAfter).toBe('c')
    expect(planTabClose('close-left', keys, 'a')).toBeNull()
  })

  it('closes the tabs to the right, leaving the target active', () => {
    const plan = planTabClose('close-right', keys, 'b')
    expect(closed(plan)).toEqual(['c', 'd'])
    expect(plan?.activeAfter).toBe('b')
    expect(planTabClose('close-right', keys, 'd')).toBeNull()
    expect(planTabClose('close-right', keys, 'missing')).toBeNull()
  })

  it('closes every tab', () => {
    expect(planTabClose('close-all', keys, 'b')).toEqual({ close: new Set(keys), activeAfter: '' })
  })
})
