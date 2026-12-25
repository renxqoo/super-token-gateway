import {
  resetCurrencyRegistry,
  setCurrencyRegistry,
} from '@gateway/console-ui/lib/currency-registry'
import {
  atomsToDecimal,
  currencyDecimalsFor,
  DEFAULT_CURRENCY_REGISTRY,
  decimalToAtoms,
  formatBpsMultiplier,
  formatBpsPercent,
  formatCurrencyAtoms,
  formatFiatCents,
  formatPerMillionRate,
  formatRateMagnitude,
  isValidCurrencyAmount,
  parseFiatToCents,
  parseRatePerMillionNumber,
} from '@gateway/console-ui/lib/money'
import { afterEach, describe, expect, it } from 'vitest'

describe('dynamic multi-currency money formatting', () => {
  afterEach(() => {
    resetCurrencyRegistry()
  })

  it('uses exact kernel decimals for USD, CNY, and POINTS', () => {
    expect(currencyDecimalsFor('USD')).toBe(9)
    expect(currencyDecimalsFor('CNY')).toBe(9)
    expect(currencyDecimalsFor('POINTS')).toBe(6)
    expect(decimalToAtoms('1.25', 'USD')).toBe('1250000000')
    expect(decimalToAtoms('0.000000001', 'USD')).toBe('1')
    expect(decimalToAtoms('8.5', 'CNY')).toBe('8500000000')
    expect(decimalToAtoms('1500.5', 'POINTS')).toBe('1500500000')
    expect(decimalToAtoms('0.000001', 'POINTS')).toBe('1')
  })

  it('formats USD, CNY, POINTS, and custom dynamic currencies with native symbols and precision', () => {
    expect(formatCurrencyAtoms('1234500000000', 'USD')).toBe('$1,234.50')
    expect(formatCurrencyAtoms('1', 'USD')).toBe('$0.000000001')
    expect(formatCurrencyAtoms('-2500000000', 'USD')).toBe('-$2.50')
    expect(formatCurrencyAtoms('2500000000', 'USD', { showSign: true })).toBe(
      '+$2.50'
    )
    expect(formatCurrencyAtoms('72500000000', 'CNY')).toBe('¥72.50')
    expect(formatCurrencyAtoms('-5000000000', 'CNY')).toBe('-¥5.00')
    expect(formatCurrencyAtoms('1500500000', 'POINTS')).toBe('1,500.50 pts')
    expect(formatCurrencyAtoms('1', 'POINTS')).toBe('0.000001 pts')
    expect(formatCurrencyAtoms('-500000', 'POINTS')).toBe('-0.50 pts')
    expect(formatCurrencyAtoms(null, 'USD')).toBe('—')
    expect(formatCurrencyAtoms('not-an-int', 'POINTS')).toBe('—')
    expect(atomsToDecimal('1250000000', 'USD')).toBe('1.25')
    expect(atomsToDecimal('1500500000', 'POINTS')).toBe('1500.5')

    setCurrencyRegistry([
      {
        code: 'EUR',
        name: 'Euro',
        symbol: '€',
        decimals: 6,
        minor_digits: 2,
        kind: 'FIAT',
        settlement_enabled: true,
        fiat_payment_enabled: true,
      },
      {
        code: 'JPY',
        name: 'Japanese Yen',
        symbol: '¥',
        decimals: 4,
        minor_digits: 0,
        kind: 'FIAT',
        settlement_enabled: true,
        fiat_payment_enabled: true,
      },
      {
        code: 'CREDITS',
        name: 'AI Credits',
        symbol: 'cr',
        decimals: 4,
        minor_digits: 2,
        kind: 'VIRTUAL',
        settlement_enabled: true,
        fiat_payment_enabled: false,
      },
    ])

    expect(currencyDecimalsFor('EUR')).toBe(6)
    expect(formatCurrencyAtoms('12500000', 'EUR')).toBe('€12.50')
    expect(decimalToAtoms('12.5', 'EUR')).toBe('12500000')
    expect(formatFiatCents(1500, 'JPY')).toBe('¥1,500')
    expect(formatCurrencyAtoms('250000', 'CREDITS')).toBe('25.00 cr')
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

  it('formats fiat cents, bps multipliers, and per-million token rates including rounding and malformed rationals', () => {
    expect(formatFiatCents(2000, 'USD')).toBe('$20.00')
    expect(formatFiatCents(19999, 'CNY')).toBe('¥199.99')
    expect(parseFiatToCents('25.50')).toBe(2550)
    expect(parseFiatToCents('0')).toBeNull()
    expect(parseFiatToCents('1.234')).toBeNull()
    expect(formatRateMagnitude(0.99999)).toBe('1.00')
    expect(formatPerMillionRate('0.99999', 'USD')).toBe('$1.00 / 1M')
    expect(parseRatePerMillionNumber('1/2/3')).toBeNull()
    expect(formatPerMillionRate('1/2/3', 'USD')).toBe('—')
    expect(formatPerMillionRate('0.15', 'USD')).toBe('$0.15 / 1M')
    expect(formatPerMillionRate('0.3', 'USD')).toBe('$0.30 / 1M')
    expect(formatPerMillionRate('0.006', 'USD')).toBe('$0.006 / 1M')
    expect(formatPerMillionRate('2', 'CNY')).toBe('¥2.00 / 1M')
    expect(formatPerMillionRate('1/3', 'USD')).toBe('$0.3333 / 1M')
    expect(formatPerMillionRate('250', 'POINTS')).toBe('250.00 pts / 1M')
    expect(formatPerMillionRate('0.0000005', 'USD')).toBe('$0.0000005 / 1M')
    expect(formatPerMillionRate('0.0000123', 'USD')).toBe('$0.0000123 / 1M')
    expect(DEFAULT_CURRENCY_REGISTRY.POINTS?.minor_digits).toBe(0)
    expect(formatBpsMultiplier(10_000)).toBe('1.00x')
    expect(formatBpsPercent(2000)).toBe('20.00%')
  })
})
