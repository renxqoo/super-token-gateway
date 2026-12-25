import { describe, expect, it } from 'vitest'
import {
  atomRationalToDisplayRate,
  buildBeijingPresetIso,
  displayRateToAtomRational,
  formatRationalDisplay,
  parsePositiveRationalInput,
  splitTimeWindow,
} from '../pricing'
import { resolveGatewayCurlOrigin } from '../quickstart'

describe('pricing helpers: cross-midnight splitting, rationals, and quickstart origin', () => {
  it('keeps same-day time window as a single segment', () => {
    expect(
      splitTimeWindow({
        timezone: 'Asia/Shanghai',
        startTime: '00:30',
        endTime: '08:30',
      })
    ).toEqual([
      {
        timezone: 'Asia/Shanghai',
        start_minute: 30,
        end_minute: 510,
      },
    ])
  })

  it('auto-splits cross-midnight windows into evening and post-midnight segments', () => {
    expect(
      splitTimeWindow({
        timezone: 'Asia/Shanghai',
        startTime: '22:00',
        endTime: '06:00',
      })
    ).toEqual([
      {
        timezone: 'Asia/Shanghai',
        start_minute: 1320,
        end_minute: 1440,
      },
      {
        timezone: 'Asia/Shanghai',
        start_minute: 0,
        end_minute: 360,
      },
    ])
  })

  it('shifts days_of_week by +1 day for the post-midnight segment', () => {
    expect(
      splitTimeWindow({
        timezone: 'Asia/Shanghai',
        startTime: '22:00',
        endTime: '06:00',
        daysOfWeek: [5, 6],
      })
    ).toEqual([
      {
        timezone: 'Asia/Shanghai',
        days_of_week: [5, 6],
        start_minute: 1320,
        end_minute: 1440,
      },
      {
        timezone: 'Asia/Shanghai',
        days_of_week: [0, 6],
        start_minute: 0,
        end_minute: 360,
      },
    ])
  })

  it('treats endTime 00:00 as 1440 without generating a zero-length segment and rejects equal bounds', () => {
    expect(
      splitTimeWindow({
        timezone: 'UTC',
        startTime: '22:00',
        endTime: '00:00',
      })
    ).toEqual([
      {
        timezone: 'UTC',
        start_minute: 1320,
        end_minute: 1440,
      },
    ])
    expect(() =>
      splitTimeWindow({
        timezone: 'UTC',
        startTime: '08:00',
        endTime: '08:00',
      })
    ).toThrow()
  })

  it('parses decimal and rational FX/multiplier inputs and converts display rates losslessly', () => {
    expect(parsePositiveRationalInput('7.25')).toEqual({
      numerator: '29',
      denominator: '4',
    })
    expect(parsePositiveRationalInput('100/725')).toEqual({
      numerator: '4',
      denominator: '29',
    })
    expect(parsePositiveRationalInput('0.5')).toEqual({
      numerator: '1',
      denominator: '2',
    })
    expect(() => parsePositiveRationalInput('0')).toThrow()
    expect(formatRationalDisplay('29', '4').decimal).toBe('7.25')

    const cnyAtomRate = displayRateToAtomRational('2.5', 'CNY', true)
    expect(cnyAtomRate).toEqual({ numerator: '2500', denominator: '1' })
    expect(atomRationalToDisplayRate(cnyAtomRate, 'CNY', true)).toBe('2.5')

    const imgAtomRate = displayRateToAtomRational('0.2', 'CNY', false)
    expect(imgAtomRate).toEqual({ numerator: '200000000', denominator: '1' })
    expect(atomRationalToDisplayRate(imgAtomRate, 'CNY', false)).toBe('0.2')
  })

  it('builds Beijing timezone preset timestamps and resolves local dev gateway origin', () => {
    const fixedNow = new Date('2026-12-22T03:00:00.000Z')
    expect(buildBeijingPresetIso(14, 0, fixedNow)).toBe(
      '2026-12-22T14:00:00+08:00'
    )
    expect(buildBeijingPresetIso(2, 0, fixedNow)).toBe(
      '2026-12-22T02:00:00+08:00'
    )

    expect(
      resolveGatewayCurlOrigin({
        origin: 'http://localhost:5173',
        port: '5173',
      })
    ).toBe('http://127.0.0.1:8080')
    expect(
      resolveGatewayCurlOrigin({
        origin: 'http://127.0.0.1:8093',
        port: '8093',
      })
    ).toBe('http://127.0.0.1:8080')
    expect(
      resolveGatewayCurlOrigin({
        origin: 'https://api.example.com',
        port: '',
      })
    ).toBe('https://api.example.com')
  })
})
