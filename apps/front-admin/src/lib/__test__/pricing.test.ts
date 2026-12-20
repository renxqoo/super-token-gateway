import { describe, expect, it } from 'vitest'
import {
  rateRowsSchema,
  ratesToRows,
  rowsToRates,
  usageRowsSchema,
} from '../pricing'

const perMillion = {
  dimension: 'input_tokens',
  price: '2.5',
  per: '1000000',
}

describe('pricing rows', () => {
  it('converts a price per million tokens to an exact rate and back', () => {
    const rates = {
      input_tokens: {
        numerator: '2500000000000000000',
        denominator: '1000000',
      },
    }

    expect(rowsToRates([perMillion])).toEqual(rates)
    expect(ratesToRows(rates)).toEqual([perMillion])
  })

  it('accepts a free dimension but rejects an empty price list', () => {
    expect(
      rateRowsSchema.safeParse([{ ...perMillion, price: '0' }]).success
    ).toBe(true)
    expect(rateRowsSchema.safeParse([]).success).toBe(false)
  })

  it('rejects duplicate dimensions', () => {
    expect(rateRowsSchema.safeParse([perMillion, perMillion]).success).toBe(
      false
    )
  })

  it('rejects the total cache write rate together with a split rate', () => {
    const rows = (...names: string[]) =>
      names.map((dimension) => ({ ...perMillion, dimension }))

    expect(
      rateRowsSchema.safeParse(
        rows('cache_write_tokens', 'cache_write_5m_tokens')
      ).success
    ).toBe(false)
    expect(
      rateRowsSchema.safeParse(
        rows('cache_write_5m_tokens', 'cache_write_1h_tokens')
      ).success
    ).toBe(true)
  })

  it('requires the total rate for the 12h subset and allows both together', () => {
    const long = { ...perMillion, dimension: 'cache_write_12h_tokens' }
    const total = { ...perMillion, dimension: 'cache_write_tokens' }
    expect(rateRowsSchema.safeParse([long]).success).toBe(false)
    expect(rateRowsSchema.safeParse([total, long]).success).toBe(true)
  })

  it.each([
    ['0.5', true],
    ['-1', false],
    ['01', false],
  ])('validates a usage quantity of %s as %s', (quantity, expected) => {
    expect(
      usageRowsSchema.safeParse([{ dimension: 'input_tokens', quantity }])
        .success
    ).toBe(expected)
  })
})
