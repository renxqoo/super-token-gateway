import { describe, expect, it } from 'vitest'
import {
  atomsToDecimal,
  currencyDecimalsFor,
  decimalToAtoms,
  formatBpsMultiplier,
  formatBpsPercent,
  formatCurrencyAtoms,
  formatFiatCents,
  formatPerMillionRate,
  isValidCurrencyAmount,
  parseFiatToCents,
} from '../money'

describe('dual-currency money formatting (USD 9-dec & POINTS 6-dec)', () => {
  it('uses exact kernel decimals for USD and POINTS', () => {
    expect(currencyDecimalsFor('USD')).toBe(9)
    expect(currencyDecimalsFor('POINTS')).toBe(6)
    expect(decimalToAtoms('1.25', 'USD')).toBe('1250000000')
    expect(decimalToAtoms('0.000000001', 'USD')).toBe('1')
    expect(decimalToAtoms('1500.5', 'POINTS')).toBe('1500500000')
    expect(decimalToAtoms('0.000001', 'POINTS')).toBe('1')
  })

  it('formats USD and POINTS atoms accurately with signs and grouping', () => {
    expect(formatCurrencyAtoms('1234500000000', 'USD')).toBe('$1,234.50')
    expect(formatCurrencyAtoms('1', 'USD')).toBe('$0.000000001')
    expect(formatCurrencyAtoms('-2500000000', 'USD')).toBe('-$2.50')
    expect(formatCurrencyAtoms('2500000000', 'USD', { showSign: true })).toBe(
      '+$2.50'
    )
    expect(formatCurrencyAtoms('1500500000', 'POINTS')).toBe('1,500.50 pts')
    expect(formatCurrencyAtoms('1', 'POINTS')).toBe('0.000001 pts')
    expect(formatCurrencyAtoms('-500000', 'POINTS')).toBe('-0.50 pts')
    expect(formatCurrencyAtoms(null, 'USD')).toBe('—')
    expect(formatCurrencyAtoms('not-an-int', 'POINTS')).toBe('—')
    expect(atomsToDecimal('1250000000', 'USD')).toBe('1.25')
    expect(atomsToDecimal('1500500000', 'POINTS')).toBe('1500.5')
  })

  it('validates decimal precision limits per currency', () => {
    expect(isValidCurrencyAmount('0.000000001', 'USD')).toBe(true)
    expect(isValidCurrencyAmount('0.0000000001', 'USD')).toBe(false)
    expect(isValidCurrencyAmount('0.000001', 'POINTS')).toBe(true)
    expect(isValidCurrencyAmount('0.0000001', 'POINTS')).toBe(false)
    expect(isValidCurrencyAmount('0', 'USD')).toBe(false)
    expect(isValidCurrencyAmount('0', 'USD', { allowZero: true })).toBe(true)
    expect(isValidCurrencyAmount('-5.5', 'USD', { allowNegative: true })).toBe(
      true
    )
  })

  it('formats fiat cents, bps multipliers, and per-million token rates', () => {
    expect(formatFiatCents(2000, 'USD')).toBe('$20.00')
    expect(formatFiatCents(19999, 'CNY')).toBe('¥199.99')
    expect(parseFiatToCents('25.50')).toBe(2550)
    expect(parseFiatToCents('0')).toBeNull()
    expect(parseFiatToCents('1.234')).toBeNull()
    expect(formatPerMillionRate('0.15', 'USD')).toBe('$0.15 / 1M')
    expect(formatPerMillionRate('1/3', 'USD')).toBe('$0.3333 / 1M')
    expect(formatPerMillionRate('250', 'POINTS')).toBe('250.00 pts / 1M')
    expect(formatBpsMultiplier(10_000)).toBe('1.00x')
    expect(formatBpsPercent(2000)).toBe('20.00%')
  })
})
