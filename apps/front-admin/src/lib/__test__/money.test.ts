import { describe, expect, it } from 'vitest'
import {
  atomsShare,
  compareAtoms,
  decimalToAtoms,
  formatAtoms,
  formatCompactAtoms,
  formatMoneyInputPreview,
  isValidAmount,
  lotKindLabel,
  minorToMajorDecimal,
  parseMajorToMinor,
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

  it('converts between minor and major currency amounts exactly', () => {
    expect(minorToMajorDecimal('5000', 2)).toBe('50.00')
    expect(minorToMajorDecimal('99', 2)).toBe('0.99')
    expect(minorToMajorDecimal('1000', 0)).toBe('1000')
    expect(minorToMajorDecimal('12345', null)).toBe('12345')

    expect(parseMajorToMinor('50', 2)).toEqual({ ok: true, minor: '5000' })
    expect(parseMajorToMinor('99.99', 2)).toEqual({ ok: true, minor: '9999' })
    expect(parseMajorToMinor('0.01', 2)).toEqual({ ok: true, minor: '1' })
    expect(parseMajorToMinor('1000', 0)).toEqual({ ok: true, minor: '1000' })
    expect(parseMajorToMinor('0', 2, { allowZero: true })).toEqual({
      ok: true,
      minor: '0',
    })
    expect(parseMajorToMinor('12345', null)).toEqual({
      ok: true,
      minor: '12345',
    })

    expect(parseMajorToMinor('10.001', 2)).toEqual({
      ok: false,
      message: '该币种最多支持 2 位小数',
    })
    expect(parseMajorToMinor('10.5', 0)).toEqual({
      ok: false,
      message: '该币种不支持小数，请填写非负整数',
    })
    expect(parseMajorToMinor('0', 2)).toEqual({
      ok: false,
      message: '金额必须大于 0',
    })
    expect(parseMajorToMinor('1000000000000000', 0)).toEqual({
      ok: false,
      message: '金额超过上限',
    })
    expect(parseMajorToMinor('1000000000000000', null)).toEqual({
      ok: false,
      message: '金额超过上限',
    })

    expect(formatMoneyInputPreview('50', 'CNY', 2)).toBe(
      '确认金额：CNY 50.00（最小货币单位 5000）'
    )
    expect(formatMoneyInputPreview('1000', 'JPY', 0)).toBe(
      '确认金额：JPY 1,000'
    )
    expect(formatMoneyInputPreview('12345', 'USDT', null)).toBe(
      '确认金额：12345 USDT（最小货币单位）'
    )
  })

  it('compacts long fractional atoms while keeping tiny non-zero values visible', () => {
    expect(formatCompactAtoms('491762401900000000000')).toBe('491.7624')
    expect(formatCompactAtoms('50000000000000000000')).toBe('50.00')
    expect(formatCompactAtoms('1230000000000')).toBe('0.0000012')
    expect(formatCompactAtoms('-1234567890000000000000')).toBe('-1,234.5678')
    expect(formatCompactAtoms(null)).toBe('—')
  })

  it('distinguishes points lot labels from fiat lot labels', () => {
    expect(lotKindLabel('CASH', 'POINTS')).toBe('付费积分')
    expect(lotKindLabel('GRANT', 'POINTS')).toBe('赠送积分')
    expect(lotKindLabel('CASH', 'CNY')).toBe('现金')
    expect(lotKindLabel('GRANT', 'USD')).toBe('赠金')
  })

  it('property: minorToMajorDecimal and parseMajorToMinor roundtrip exactly across currency digits', () => {
    let seed = 20261209
    const nextInt = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % max
    }
    for (const digits of [0, 1, 2, 3, 4]) {
      const boundaries = [
        0n,
        1n,
        9n,
        10n,
        99n,
        100n,
        999_999_999_999n,
        1_000_000_000_000n,
      ]
      for (const minor of boundaries) {
        const major = minorToMajorDecimal(minor.toString(), digits)
        const parsed = parseMajorToMinor(major, digits, {
          allowZero: minor === 0n,
        })
        expect(parsed, `digits=${digits} minor=${minor}`).toEqual({
          ok: true,
          minor: minor.toString(),
        })
      }
      for (let i = 0; i < 40; i++) {
        const minor = BigInt(1 + nextInt(999_999_999))
        const major = minorToMajorDecimal(minor.toString(), digits)
        expect(parseMajorToMinor(major, digits)).toEqual({
          ok: true,
          minor: minor.toString(),
        })
        if (digits > 0) {
          const tooManyDecimals = `1.${'1'.repeat(digits + 1)}`
          expect(parseMajorToMinor(tooManyDecimals, digits).ok).toBe(false)
        }
      }
    }
  })

  it('property: formatCompactAtoms never collapses any positive atom amount to zero', () => {
    for (let exp = 0n; exp <= 22n; exp++) {
      for (const coeff of [1n, 5n, 9n]) {
        const atoms = (coeff * 10n ** exp).toString()
        const rendered = formatCompactAtoms(atoms)
        expect(rendered, `atoms=${atoms}`).not.toBe('0.00')
        expect(rendered, `atoms=${atoms}`).toMatch(/[1-9]/)
      }
    }
  })
})
