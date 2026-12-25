import {
  atomsShare,
  atomsToDecimal,
  currencyBadgeLabel,
  currencyDecimalsFor,
  currencySelectLabel,
  currencyUnitLabel,
  decimalToAtoms,
  formatAtoms,
  formatBpsMultiplier,
  formatBpsPercent,
  formatCurrencyAtoms,
  formatFiatCents,
  formatFxRateSnapshot,
  formatPerMillionRate,
  formatPerUnitRate,
  formatUsdAtoms,
  isValidCurrencyAmount,
  parseFiatAllowZeroToCents,
  parseFiatToCents,
  resolveSettlementCurrency,
  splitMicroDecimals,
  type CurrencyMetadata,
} from '@gateway/console-ui/lib/money'
import { describe, expect, it } from 'vitest'

const eurMeta: CurrencyMetadata = {
  code: 'EUR',
  name: 'Euro',
  symbol: '€',
  decimals: 9,
  minor_digits: 2,
  kind: 'FIAT',
  settlement_enabled: true,
  fiat_payment_enabled: true,
}

const jpyMeta: CurrencyMetadata = {
  code: 'JPY',
  name: 'Japanese Yen',
  symbol: '¥',
  decimals: 6,
  minor_digits: 0,
  kind: 'FIAT',
  settlement_enabled: true,
  fiat_payment_enabled: true,
}

const credMeta: CurrencyMetadata = {
  code: 'CRED',
  name: 'AI Credits',
  symbol: 'cr',
  decimals: 4,
  minor_digits: 0,
  kind: 'VIRTUAL',
  settlement_enabled: true,
  fiat_payment_enabled: false,
}

const customCatalog = [eurMeta, jpyMeta, credMeta]

describe('dynamic multi-currency money helpers', () => {
  it('resolves exact decimals for builtin CNY/USD/POINTS and dynamic currencies', () => {
    expect(currencyDecimalsFor('CNY')).toBe(9)
    expect(currencyDecimalsFor('USD')).toBe(9)
    expect(currencyDecimalsFor('POINTS')).toBe(6)
    expect(currencyDecimalsFor('EUR', customCatalog)).toBe(9)
    expect(currencyDecimalsFor('JPY', customCatalog)).toBe(6)
    expect(currencyDecimalsFor('CRED', customCatalog)).toBe(4)
  })

  it('formats CNY, USD, POINTS, and dynamic EUR/JPY/CRED atoms accurately', () => {
    expect(formatCurrencyAtoms('0', 'USD')).toBe('$0.00')
    expect(formatCurrencyAtoms('1500000000', 'USD')).toBe('$1.50')
    expect(formatCurrencyAtoms('1234567890000', 'USD')).toBe('$1,234.56789')
    expect(formatCurrencyAtoms('-4250000000', 'USD')).toBe('-$4.25')
    expect(formatCurrencyAtoms('250000000', 'USD', { showSign: true })).toBe(
      '+$0.25'
    )
    expect(formatCurrencyAtoms('1', 'USD')).toBe('$0.000000001')

    expect(formatAtoms('1500000000', 'CNY')).toBe('¥1.50')
    expect(formatAtoms('-12500000000', 'CNY')).toBe('-¥12.50')
    expect(formatAtoms('500000000', 'CNY', { showSign: true })).toBe('+¥0.50')

    expect(formatCurrencyAtoms('0', 'POINTS')).toBe('0.00 pts')
    expect(formatCurrencyAtoms('1234500000', 'POINTS')).toBe('1,234.50 pts')
    expect(formatCurrencyAtoms('-5000000', 'POINTS')).toBe('-5.00 pts')
    expect(formatCurrencyAtoms('1250000', 'POINTS', { showSign: true })).toBe(
      '+1.25 pts'
    )
    expect(formatCurrencyAtoms('1', 'POINTS')).toBe('0.000001 pts')

    expect(formatAtoms('2750000000', 'EUR', { catalog: customCatalog })).toBe(
      '€2.75'
    )
    expect(formatAtoms('-1500000000', 'EUR', { catalog: customCatalog })).toBe(
      '-€1.50'
    )
    expect(formatAtoms('500000000', 'JPY', { catalog: customCatalog })).toBe(
      '¥500.00'
    )
    expect(formatAtoms('125000', 'CRED', { catalog: customCatalog })).toBe(
      '12.50 cr'
    )
  })

  it('parses decimal strings strictly within each currency scale', () => {
    expect(decimalToAtoms('12.345678901', 'USD')).toBe('12345678901')
    expect(atomsToDecimal('12345678901', 'USD')).toBe('12.345678901')
    expect(isValidCurrencyAmount('1.123456789', 'USD')).toBe(true)
    expect(isValidCurrencyAmount('1.1234567890', 'USD')).toBe(false)

    expect(decimalToAtoms('99.5', 'CNY')).toBe('99500000000')
    expect(atomsToDecimal('99500000000', 'CNY')).toBe('99.5')

    expect(decimalToAtoms('42.123456', 'POINTS')).toBe('42123456')
    expect(atomsToDecimal('42123456', 'POINTS')).toBe('42.123456')
    expect(isValidCurrencyAmount('1.123456', 'POINTS')).toBe(true)
    expect(isValidCurrencyAmount('1.1234567', 'POINTS')).toBe(false)

    expect(decimalToAtoms('10.25', 'EUR', {}, customCatalog)).toBe(
      '10250000000'
    )
    expect(decimalToAtoms('10.1234', 'CRED', {}, customCatalog)).toBe('101234')
    expect(isValidCurrencyAmount('10.12345', 'CRED', {}, customCatalog)).toBe(
      false
    )
  })

  it('produces dynamic badges, unit labels, and select labels', () => {
    expect(currencyBadgeLabel('USD')).toBe('USD ($)')
    expect(currencyBadgeLabel('CNY')).toBe('CNY (¥)')
    expect(currencyBadgeLabel('POINTS')).toBe('POINTS (pts)')
    expect(currencyBadgeLabel('EUR', customCatalog)).toBe('EUR (€)')

    expect(currencyUnitLabel('USD')).toBe('USD')
    expect(currencyUnitLabel('CNY')).toBe('CNY')
    expect(currencyUnitLabel('POINTS')).toBe('pts')
    expect(currencyUnitLabel('EUR', customCatalog)).toBe('EUR')
    expect(currencyUnitLabel('CRED', customCatalog)).toBe('cr')

    expect(
      currencySelectLabel({
        code: 'CNY',
        name: 'Chinese Yuan',
        symbol: '¥',
        decimals: 9,
        minor_digits: 2,
        kind: 'FIAT',
        settlement_enabled: true,
        fiat_payment_enabled: true,
      })
    ).toBe('CNY (¥ 人民币)')
    expect(
      currencySelectLabel({
        code: 'USD',
        name: 'US Dollar',
        symbol: '$',
        decimals: 9,
        minor_digits: 2,
        kind: 'FIAT',
        settlement_enabled: true,
        fiat_payment_enabled: true,
      })
    ).toBe('USD ($ 美元)')
    expect(
      currencySelectLabel({
        code: 'POINTS',
        name: 'Service Points',
        symbol: 'pts',
        decimals: 6,
        minor_digits: 0,
        kind: 'VIRTUAL',
        settlement_enabled: true,
        fiat_payment_enabled: false,
      })
    ).toBe('POINTS (积分)')
    expect(currencySelectLabel(eurMeta)).toBe('EUR (€ Euro)')
  })

  it('formats and parses fiat minor units across USD, CNY, EUR, and zero-minor JPY', () => {
    expect(formatFiatCents(5000, 'USD')).toBe('$50.00')
    expect(formatFiatCents(123450, 'CNY')).toBe('¥1,234.50')
    expect(formatFiatCents(2500, 'EUR', customCatalog)).toBe('€25.00')
    expect(formatFiatCents(1500, 'JPY', customCatalog)).toBe('¥1,500')
    expect(parseFiatToCents('50')).toBe(5000)
    expect(parseFiatToCents('12.34')).toBe(1234)
    expect(parseFiatToCents('0')).toBeNull()
    expect(parseFiatToCents('12.345')).toBeNull()
    expect(parseFiatToCents('-10')).toBeNull()
    expect(parseFiatToCents('5000', 0)).toBe(5000)
    expect(parseFiatToCents('50.5', 0)).toBeNull()
    expect(parseFiatAllowZeroToCents('0')).toBe(0)
    expect(parseFiatAllowZeroToCents('0.00')).toBe(0)
    expect(parseFiatAllowZeroToCents('12.5')).toBe(1250)
  })

  it('formats per-1M and per-unit pricing rates across currencies', () => {
    expect(formatPerMillionRate('2.50', 'USD')).toBe('$2.50 / 1M')
    expect(formatPerMillionRate('10/3', 'USD')).toBe('$3.3333 / 1M')
    expect(formatPerMillionRate('14.4', 'CNY')).toBe('¥14.40 / 1M')
    expect(formatPerMillionRate('2500', 'POINTS')).toBe('2,500.00 pts / 1M')
    expect(formatPerMillionRate('4.2', 'EUR', customCatalog)).toBe('€4.20 / 1M')
    expect(formatPerUnitRate('1.5', 'CNY', '秒')).toBe('¥1.50 / 秒')
    expect(formatPerUnitRate('0.08', 'EUR', '张', customCatalog)).toBe(
      '€0.08 / 张'
    )
    expect(formatPerMillionRate('0.0000005', 'USD')).toBe('$0.0000005 / 1M')
    expect(formatPerMillionRate('0.0000123', 'USD')).toBe('$0.0000123 / 1M')
  })

  it('formats exact and approximate FX rate snapshots', () => {
    expect(formatFxRateSnapshot('72/10', 'USD', 'CNY')).toBe('1 USD = 7.2 CNY')
    expect(formatFxRateSnapshot('1000/1', 'USD', 'POINTS')).toBe(
      '1 USD = 1,000 POINTS'
    )
    expect(formatFxRateSnapshot('100/720', 'CNY', 'USD')).toBe(
      '1 CNY ≈ 0.1389 USD (5/36)'
    )
    expect(formatFxRateSnapshot(null, 'CNY', 'USD')).toBeNull()
  })

  it('handles invalid inputs, micro-decimal splits, share clamps, and bps helpers', () => {
    expect(formatCurrencyAtoms(null, 'USD')).toBe('—')
    expect(formatCurrencyAtoms(undefined, 'USD')).toBe('—')
    expect(formatCurrencyAtoms('not-a-number', 'USD')).toBe('—')
    expect(formatCurrencyAtoms('0123', 'USD')).toBe('—')
    expect(formatUsdAtoms(1_250_000_000n, { fixedDecimals: 4 })).toBe('$1.2500')
    expect(resolveSettlementCurrency(' cny ')).toBe('CNY')
    expect(resolveSettlementCurrency('invalid!')).toBe('USD')
    expect(splitMicroDecimals('$1.23456')).toEqual({
      lead: '$1.23',
      tail: '456',
      suffix: '',
    })
    expect(splitMicroDecimals('12.3456 pts')).toEqual({
      lead: '12.34',
      tail: '56',
      suffix: ' pts',
    })
    expect(splitMicroDecimals('$1.23')).toBeNull()
    expect(atomsShare('250', '1000')).toBe(25)
    expect(atomsShare('1500', '1000')).toBe(100)
    expect(atomsShare('-10', '1000')).toBe(0)
    expect(atomsShare('10', '0')).toBe(0)
    expect(formatBpsMultiplier(12500)).toBe('1.25x')
    expect(formatBpsPercent(500)).toBe('5.00%')
  })
})
