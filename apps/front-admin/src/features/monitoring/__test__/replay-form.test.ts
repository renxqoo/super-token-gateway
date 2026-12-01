import { describe, expect, it } from 'vitest'
import { replayDefaults, replaySchema } from '../replay-form'

const policy_version = 'a'.repeat(64)

const isValid = (from: string, to: string) =>
  replaySchema.safeParse({ policy_version, from, to }).success

describe('usage replay form', () => {
  it('accepts exactly 24 hours and rejects one more second', () => {
    expect(isValid('2026-01-01T00:00:00', '2026-01-02T00:00:00')).toBe(true)
    expect(isValid('2026-01-01T00:00:00', '2026-01-02T00:00:01')).toBe(false)
  })

  it('rejects an empty or reversed range', () => {
    expect(isValid('2026-01-01T00:00:00', '2026-01-01T00:00:00')).toBe(false)
    expect(isValid('2026-01-02T00:00:00', '2026-01-01T00:00:00')).toBe(false)
  })

  it('starts from the window of the selected finding', () => {
    const values = replaySchema.parse(
      replayDefaults({
        policy_version,
        window_start: '2026-01-01T08:00:00.000Z',
      })
    )

    expect(values).toEqual({
      policy_version,
      from: '2026-01-01T08:00:00.000Z',
      to: '2026-01-01T09:00:00.000Z',
    })
  })
})
