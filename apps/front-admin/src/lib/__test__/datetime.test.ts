import { describe, expect, it } from 'vitest'
import {
  formatDateTime,
  isoToLocalInput,
  localInputToIso,
  nowLocalInput,
} from '../datetime'

const iso = new Date(2026, 11, 1, 22, 19, 28, 516).toISOString()

describe('date and time', () => {
  it.each([
    ['ISO 8601', iso],
    ['PostgreSQL text', iso.replace('T', ' ').replace('Z', '+00')],
  ])('shows the local time for %s', (_label, value) => {
    expect(formatDateTime(value)).toBe('2026-12-01 22:19:28')
  })

  it('shows a dash for a missing time and keeps unreadable text', () => {
    expect(formatDateTime(null)).toBe('—')
    expect(formatDateTime('unknown')).toBe('unknown')
  })

  it('converts a local input value to the same moment and back', () => {
    const input = '2026-12-01T22:19:28'

    expect(localInputToIso(input)).toBe(iso.replace('.516', '.000'))
    expect(isoToLocalInput(iso)).toBe(input)
  })

  it('rounds nowLocalInput up to second precision so it never predates a same-second order', () => {
    expect(nowLocalInput(new Date(2026, 11, 8, 9, 20, 30, 250))).toBe(
      '2026-12-08T09:20:31'
    )
    expect(nowLocalInput(new Date(2026, 11, 8, 9, 20, 30, 0))).toBe(
      '2026-12-08T09:20:30'
    )
  })
})
