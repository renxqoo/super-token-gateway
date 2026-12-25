import {
  formatDateTime,
  isoToLocalInput,
  localInputToIso,
  nowLocalInput,
} from '@gateway/console-ui/lib/datetime'
import { describe, expect, it } from 'vitest'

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

  it('property: nowLocalInput never predates t and stays within 1 second across boundaries', () => {
    const anchors = [
      new Date(2026, 0, 1, 0, 0, 0, 0),
      new Date(2026, 11, 31, 23, 59, 59, 0),
      new Date(2026, 5, 15, 12, 34, 59, 0),
    ]
    for (const anchor of anchors) {
      for (const ms of [0, 1, 2, 499, 500, 998, 999]) {
        const t = new Date(anchor.getTime() + ms)
        const formatted = nowLocalInput(t)
        const parsedMs = new Date(formatted).getTime()
        expect(parsedMs, `t=${t.toISOString()}`).toBeGreaterThanOrEqual(
          t.getTime()
        )
        expect(parsedMs - t.getTime(), `t=${t.toISOString()}`).toBeLessThan(
          1000
        )
        expect(parsedMs % 1000).toBe(0)
      }
    }
  })

  it('property: localInputToIso preserves sub-second original timestamp when input is unchanged', () => {
    for (const ms of [0, 1, 42, 516, 999]) {
      const original = new Date(2026, 11, 1, 22, 19, 28, ms).toISOString()
      const local = isoToLocalInput(original)
      expect(localInputToIso(local, original)).toBe(original)
    }
  })
})
