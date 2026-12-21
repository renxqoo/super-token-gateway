import {
  CURRENCY_DECIMALS,
  formatAtomsToDecimal,
  isSettlementCurrency,
  parseDecimalToAtoms,
  type SettlementCurrency,
} from '@gateway/kernel'

export type AmountRule = { allowZero?: boolean; allowNegative?: boolean }

const atomsPattern = /^-?(0|[1-9][0-9]*)$/

export function resolveSettlementCurrency(
  value: string | null | undefined
): SettlementCurrency {
  return isSettlementCurrency(value) ? value : 'USD'
}

export function currencyDecimalsFor(currency: SettlementCurrency): number {
  return CURRENCY_DECIMALS[currency]
}

export function currencyUnitLabel(currency: SettlementCurrency): string {
  return currency === 'POINTS' ? 'pts' : 'USD'
}

export function currencyBadgeLabel(currency: SettlementCurrency): string {
  return currency === 'POINTS' ? 'POINTS (6位)' : 'USD (9位)'
}

export function groupThousands(decimal: string): string {
  const negative = decimal.startsWith('-')
  const [integer, fraction] = (negative ? decimal.slice(1) : decimal).split('.')
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`
}

export function atomsToDecimal(
  atoms: string | bigint,
  currency: SettlementCurrency
): string {
  return formatAtomsToDecimal(atoms, { currency, trimTrailingZeros: true })
}

export function formatAtomsNumeric(
  atoms: string | bigint | null | undefined,
  currency: SettlementCurrency,
  options?: { minDecimals?: number; fixedDecimals?: number }
): string {
  if (atoms === null || atoms === undefined) return '—'
  if (typeof atoms === 'string' && !atomsPattern.test(atoms)) return '—'
  const raw =
    options?.fixedDecimals !== undefined
      ? formatAtomsToDecimal(atoms, {
          currency,
          fixedDecimals: options.fixedDecimals,
        })
      : formatAtomsToDecimal(atoms, {
          currency,
          trimTrailingZeros: true,
          minDecimals: options?.minDecimals ?? 2,
        })
  return groupThousands(raw)
}

export function formatCurrencyAtoms(
  atoms: string | bigint | null | undefined,
  currency: SettlementCurrency,
  options?: {
    minDecimals?: number
    fixedDecimals?: number
    showSign?: boolean
  }
): string {
  if (atoms === null || atoms === undefined) return '—'
  if (typeof atoms === 'string' && !atomsPattern.test(atoms)) return '—'
  const numeric = typeof atoms === 'bigint' ? atoms : BigInt(atoms)
  const negative = numeric < 0n
  const positive = numeric > 0n
  const abs = negative ? -numeric : numeric
  const formatted = formatAtomsNumeric(abs, currency, options)
  const prefix = negative ? '-' : options?.showSign && positive ? '+' : ''
  if (currency === 'USD') return `${prefix}$${formatted}`
  return `${prefix}${formatted} pts`
}

export function decimalToAtoms(
  value: string,
  currency: SettlementCurrency,
  rule: AmountRule = {}
): string {
  return parseDecimalToAtoms(value.trim(), { currency, ...rule })
}

export function isValidCurrencyAmount(
  value: string,
  currency: SettlementCurrency,
  rule: AmountRule = {}
): boolean {
  try {
    parseDecimalToAtoms(value.trim(), { currency, ...rule })
    return true
  } catch {
    return false
  }
}

export function isNegativeAtoms(atoms: string): boolean {
  return atoms.startsWith('-')
}

export function formatFiatCents(
  cents: number,
  fiatCurrency: 'USD' | 'CNY'
): string {
  const negative = cents < 0
  const abs = Math.abs(Math.trunc(cents))
  const whole = Math.floor(abs / 100).toString()
  const frac = String(abs % 100).padStart(2, '0')
  const grouped = groupThousands(`${whole}.${frac}`)
  const symbol = fiatCurrency === 'CNY' ? '¥' : '$'
  return `${negative ? '-' : ''}${symbol}${grouped}`
}

export function parseFiatToCents(raw: string): number | null {
  const trimmed = raw.trim()
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(trimmed)
  if (!match) return null
  const whole = Number(match[1])
  const frac = Number((match[2] ?? '').padEnd(2, '0'))
  const cents = whole * 100 + frac
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > 1_000_000_000) {
    return null
  }
  return cents
}

export function parseFiatAllowZeroToCents(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === '0' || trimmed === '0.0' || trimmed === '0.00') return 0
  return parseFiatToCents(trimmed)
}

export function parseRatePerMillionNumber(
  raw: string | undefined
): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.includes('/')) {
    const [numStr, denStr] = trimmed.split('/')
    const num = Number(numStr)
    const den = Number(denStr)
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null
    return num / den
  }
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : null
}

export function formatPerMillionRate(
  raw: string | undefined,
  currency: SettlementCurrency = 'USD'
): string {
  const value = parseRatePerMillionNumber(raw)
  if (value === null) return '—'
  const formatted =
    value === 0
      ? '0.00'
      : value >= 1
        ? groupThousands(
            value
              .toFixed(4)
              .replace(/0+$/, '')
              .replace(/\.$/, '')
              .replace(/^(\d+)$/, '$1.00')
              .replace(/\.(\d)$/, '.$10')
          )
        : value >= 0.01
          ? value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
          : value.toPrecision(3)
  return currency === 'USD' ? `$${formatted} / 1M` : `${formatted} pts / 1M`
}

export function formatBpsMultiplier(bps: number): string {
  return `${(bps / 10_000).toFixed(2)}x`
}

export function formatBpsPercent(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`
}
