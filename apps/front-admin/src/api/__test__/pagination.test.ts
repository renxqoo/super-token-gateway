import { describe, expect, it } from 'vitest'
import {
  fetchAll,
  toPageQuery,
  toPageView,
  type PageQuery,
} from '../pagination'

const numbers = (length: number) => Array.from({ length }, (_, i) => i)

describe('pagination', () => {
  it('requests one extra row to find the next page', () => {
    expect(toPageQuery(3, 20)).toEqual({ limit: 21, offset: 40 })
  })

  it('hides the extra row and reports a next page without a total', () => {
    expect(toPageView({ items: numbers(21) }, 1, 20)).toEqual({
      rows: numbers(20),
      hasNext: true,
      total: undefined,
    })
    expect(toPageView({ items: numbers(20) }, 1, 20).hasNext).toBe(false)
  })

  it('uses the total when the server returns one', () => {
    expect(toPageView({ items: numbers(21), total: 41 }, 2, 20).hasNext).toBe(
      true
    )
    expect(toPageView({ items: numbers(20), total: 40 }, 2, 20).hasNext).toBe(
      false
    )
  })

  it('loads every batch in order until a short page', async () => {
    const source = numbers(450)
    const items = await fetchAll(({ limit, offset }: PageQuery) =>
      Promise.resolve({ items: source.slice(offset, offset + limit) })
    )

    expect(items).toEqual(source)
  })

  it('stops at the item limit when the server keeps returning full pages', async () => {
    const items = await fetchAll(
      ({ limit }: PageQuery) => Promise.resolve({ items: numbers(limit) }),
      400
    )

    expect(items).toHaveLength(400)
  })
})
