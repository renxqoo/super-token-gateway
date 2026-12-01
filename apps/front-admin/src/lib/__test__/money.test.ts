import { describe, expect, it } from 'vitest'
import {
  atomsShare,
  compareAtoms,
  decimalToAtoms,
  formatAtoms,
  isValidAmount,
} from '../money'

describe('money', () => {
  it('formats amounts beyond the safe integer range without losing digits', () => {
    expect(formatAtoms('9007199254740993000000000000000001')).toBe(
      '9,007,199,254,740,993.000000000000000001'
    )
    expect(formatAtoms('-1234500000000000000000')).toBe('-1,234.50')
  })

  it.each([null, undefined, '', '1.5', 'abc'])(
    'shows a dash instead of an amount for %j',
    (value) => {
      expect(formatAtoms(value)).toBe('—')
    }
  )

  it('converts the smallest unit exactly', () => {
    expect(decimalToAtoms('0.000000000000000001')).toBe('1')
    expect(decimalToAtoms('12.5')).toBe('12500000000000000000')
  })

  it.each([
    ['0', {}, false],
    ['0', { allowZero: true }, true],
    ['-1', {}, false],
    ['-1', { allowNegative: true }, true],
    ['0.0000000000000000001', {}, false],
    ['1e3', {}, false],
  ])('validates %s with %j as %s', (value, rule, expected) => {
    expect(isValidAmount(value, rule)).toBe(expected)
  })

  it('compares and scales amounts that Number cannot tell apart', () => {
    expect(compareAtoms('9007199254740993', '9007199254740992')).toBe(1)
    expect(compareAtoms('-2', '1')).toBe(-1)
    expect(compareAtoms('5', '5')).toBe(0)
    expect(
      atomsShare('250000000000000000000000', '1000000000000000000000000')
    ).toBe(25)
  })

  it('draws no bar for zero, negative or incomparable amounts', () => {
    expect(atomsShare('0', '10')).toBe(0)
    expect(atomsShare('-5', '10')).toBe(0)
    expect(atomsShare('-5', '-5')).toBe(0)
  })
})
