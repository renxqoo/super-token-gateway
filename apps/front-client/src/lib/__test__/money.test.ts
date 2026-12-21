import { describe, expect, it } from 'vitest'
import {
  atomsToDecimal,
  currencyDecimalsFor,
  decimalToAtoms,
  formatCurrencyAtoms,
  formatFiatCents,
  formatPerMillionRate,
  isValidCurrencyAmount,
  parseFiatToCents,
} from '../money'

describe('dual-currency money helpers (USD 9-dec / POINTS 6-dec)', () => {
  it('uses exact kernel decimals for USD and POINTS', () => {
    expect(currencyDecimalsFor('USD')).toBe(9)
    expect(currencyDecimalsFor('POINTS')).toBe(6)
  })

  it('formats USD atoms (9 decimals) with $ prefix and thousands grouping', () => {
    expect(formatCurrencyAtoms('0', 'USD')).toBe('$0.00')
    expect(formatCurrencyAtoms('1500000000', 'USD')).toBe('$1.50')
    expect(formatCurrencyAtoms('1234567890000', 'USD')).toBe('$1,234.56789')
    expect(formatCurrencyAtoms('-4250000000', 'USD')).toBe('-$4.25')
    expect(formatCurrencyAtoms('250000000', 'USD', { showSign: true })).toBe(
      '+$0.25'
    )
    expect(formatCurrencyAtoms('1', 'USD')).toBe('$0.000000001')
  })

  it('formats POINTS atoms (6 decimals) with pts suffix and thousands grouping', () => {
    expect(formatCurrencyAtoms('0', 'POINTS')).toBe('0.00 pts')
    expect(formatCurrencyAtoms('1234500000', 'POINTS')).toBe('1,234.50 pts')
    expect(formatCurrencyAtoms('-5000000', 'POINTS')).toBe('-5.00 pts')
    expect(formatCurrencyAtoms('1250000', 'POINTS', { showSign: true })).toBe(
      '+1.25 pts'
    )
    expect(formatCurrencyAtoms('1', 'POINTS')).toBe('0.000001 pts')
  })

  it('parses decimal strings strictly within each currency scale', () => {
    expect(decimalToAtoms('12.345678901', 'USD')).toBe('12345678901')
    expect(atomsToDecimal('12345678901', 'USD')).toBe('12.345678901')
    expect(isValidCurrencyAmount('1.123456789', 'USD')).toBe(true)
    expect(isValidCurrencyAmount('1.1234567890', 'USD')).toBe(false)

    expect(decimalToAtoms('42.123456', 'POINTS')).toBe('42123456')
    expect(atomsToDecimal('42123456', 'POINTS')).toBe('42.123456')
    expect(isValidCurrencyAmount('1.123456', 'POINTS')).toBe(true)
    expect(isValidCurrencyAmount('1.1234567', 'POINTS')).toBe(false)
  })

  it('formats and parses fiat cents for USD and CNY', () => {
    expect(formatFiatCents(5000, 'USD')).toBe('$50.00')
    expect(formatFiatCents(123450, 'CNY')).toBe('¥1,234.50')
    expect(parseFiatToCents('50')).toBe(5000)
    expect(parseFiatToCents('12.34')).toBe(1234)
    expect(parseFiatToCents('0')).toBeNull()
    expect(parseFiatToCents('12.345')).toBeNull()
    expect(parseFiatToCents('-10')).toBeNull()
  })

  it('formats per-1M pricing rates for both decimal and rational strings', () => {
    expect(formatPerMillionRate('2.50', 'USD')).toBe('$2.50 / 1M')
    expect(formatPerMillionRate('10/3', 'USD')).toBe('$3.3333 / 1M')
    expect(formatPerMillionRate('2500', 'POINTS')).toBe('2,500.00 pts / 1M')
  })
})
