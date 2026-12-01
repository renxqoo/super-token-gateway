import { describe, expect, it } from 'vitest'
import { createIntentIds } from '../intent-id'

function createIds() {
  let count = 0
  return createIntentIds(() => `id-${++count}`)
}

describe('createIntentIds', () => {
  it('reuses the ID when the same content is submitted again', () => {
    const ids = createIds()

    expect(ids.idFor({ amount: '1' })).toBe('id-1')
    expect(ids.idFor({ amount: '1' })).toBe('id-1')
  })

  it('creates an ID for changed content or a new operation', () => {
    const ids = createIds()

    expect(ids.idFor({ amount: '1' })).toBe('id-1')
    expect(ids.idFor({ amount: '2' })).toBe('id-2')
    ids.reset()
    expect(ids.idFor({ amount: '2' })).toBe('id-3')
  })
})
