import { describe, expect, it } from 'vitest'
import {
  formatFxRate,
  formatRatioPercent,
  fxRateSchema,
  ratioPercentInput,
} from '../ratio'

it('keeps exchange rates as decimals and accepts exact reciprocal rates', () => {
  expect(formatFxRate('667', '100')).toBe('6.67')
  expect(fxRateSchema.parse('6.67')).toEqual({
    numerator: '667',
    denominator: '100',
  })
  expect(fxRateSchema.parse('100/667')).toEqual({
    numerator: '100',
    denominator: '667',
  })
  expect(fxRateSchema.safeParse('6.67%').success).toBe(false)
})

describe('percentage and exact ratio conversion', () => {
  it('handles a percentage whose display has more digits than the API numerator', () => {
    const numerator = '9'.repeat(38)
    const percent = `${numerator}00%`
    expect(formatRatioPercent(numerator, '1')).toBe(percent)
    expect(ratioPercentInput(38).schema.parse(percent)).toEqual({
      numerator,
      denominator: '1',
    })
  })

  it('represents the smallest power-of-ten ratio at the API precision', () => {
    const denominator = '1' + '0'.repeat(37)
    const percent = '0.' + '0'.repeat(34) + '1'
    expect(formatRatioPercent('1', denominator)).toBe(`${percent}%`)
    expect(ratioPercentInput(38).schema.parse(percent)).toEqual({
      numerator: '1',
      denominator,
    })
  })

  it('rejects a new percentage whose reduced ratio exceeds the endpoint limit', () => {
    const schema = ratioPercentInput(13).schema
    expect(schema.safeParse('0.00000000001').success).toBe(false)
    expect(schema.parse('0.0000000001')).toEqual({
      numerator: '1',
      denominator: '1000000000000',
    })
  })

  it('preserves an exact recurring ratio when the same displayed percentage is pasted', () => {
    const original = { numerator: '2', denominator: '6' }
    const { schema } = ratioPercentInput(38, original)
    expect(schema.parse('33.3333330%')).toEqual(original)
    expect(schema.parse('33.3%')).toEqual({
      numerator: '333',
      denominator: '1000',
    })
  })

  it('accepts fractional percentages for new exact ratios with recurring decimal displays', () => {
    const schema = ratioPercentInput(38).schema
    expect(schema.parse('100/3%')).toEqual({
      numerator: '1',
      denominator: '3',
    })
    expect(schema.safeParse('100/0%').success).toBe(false)
  })
})
