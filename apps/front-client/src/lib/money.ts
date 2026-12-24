import {
  DEFAULT_CURRENCY_DECIMALS,
  formatAtomsToDecimal,
  formatDecimalRational,
  isSettlementCurrency,
  parseDecimalToAtoms,
  reduceRational,
  type CurrencyCode,
  type SettlementCurrency,
} from '@gateway/kernel'

export type CurrencyMetadata = {
  code: string
  name: string
  symbol: string
  decimals: number
  minor_digits: number
  kind: 'FIAT' | 'VIRTUAL'
  settlement_enabled: boolean
  fiat_payment_enabled: boolean
}

export type CurrencyCatalog =
  | CurrencyMetadata
  | Readonly<Record<string, CurrencyMetadata>>
  | readonly CurrencyMetadata[]

export type AmountRule = { allowZero?: boolean; allowNegative?: boolean }

export const BUILTIN_CURRENCY_LIST: readonly CurrencyMetadata[] = [
  {
    code: 'CNY',
    name: 'Chinese Yuan',
    symbol: '¥',
    decimals: 9,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: true,
  },
  {
    code: 'USD',
    name: 'US Dollar',
    symbol: '$',
    decimals: 9,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: true,
  },
  {
    code: 'POINTS',
    name: 'Service Points',
    symbol: 'pts',
    decimals: 6,
    minor_digits: 0,
    kind: 'VIRTUAL',
    settlement_enabled: true,
    fiat_payment_enabled: false,
  },
]

export const BUILTIN_CURRENCY_MAP: Readonly<Record<string, CurrencyMetadata>> =
  Object.fromEntries(BUILTIN_CURRENCY_LIST.map((item) => [item.code, item]))

const LOCALIZED_CURRENCY_NAMES: Readonly<Record<string, string>> = {
  CNY: '人民币',
  USD: '美元',
  POINTS: '积分',
}

const atomsPattern = /^-?(0|[1-9][0-9]*)$/
const wordSymbolPattern = /^[A-Za-z0-9]+$/

export function toCurrencyMap(
  catalog?: CurrencyCatalog
): Readonly<Record<string, CurrencyMetadata>> {
  if (!catalog) return BUILTIN_CURRENCY_MAP
  if (Array.isArray(catalog)) {
    const map: Record<string, CurrencyMetadata> = { ...BUILTIN_CURRENCY_MAP }
    for (const item of catalog) {
      map[item.code.toUpperCase()] = item
    }
    return map
  }
  if ('code' in catalog && typeof catalog.code === 'string') {
    return {
      ...BUILTIN_CURRENCY_MAP,
      [catalog.code.toUpperCase()]: catalog as CurrencyMetadata,
    }
  }
  return {
    ...BUILTIN_CURRENCY_MAP,
    ...(catalog as Readonly<Record<string, CurrencyMetadata>>),
  }
}

export function resolveSettlementCurrency(
  value: string | null | undefined
): SettlementCurrency {
  const normalized = value?.trim().toUpperCase()
  return normalized && isSettlementCurrency(normalized) ? normalized : 'USD'
}

export function resolveCurrencyMetadata(
  currency: CurrencyCode | string,
  catalog?: CurrencyCatalog
): CurrencyMetadata {
  const code = currency.trim().toUpperCase() || 'USD'
  if (catalog) {
    if (Array.isArray(catalog)) {
      const found = catalog.find((item) => item.code.toUpperCase() === code)
      if (found) return found
    } else if ('code' in catalog && typeof catalog.code === 'string') {
      if (catalog.code.toUpperCase() === code) {
        return catalog as CurrencyMetadata
      }
    } else if (Object.hasOwn(catalog, code)) {
      const entry = (catalog as Readonly<Record<string, CurrencyMetadata>>)[
        code
      ]
      if (entry) return entry
    }
  }
  if (Object.hasOwn(BUILTIN_CURRENCY_MAP, code)) {
    return BUILTIN_CURRENCY_MAP[code]!
  }
  const defaultDecimals = Object.hasOwn(DEFAULT_CURRENCY_DECIMALS, code)
    ? DEFAULT_CURRENCY_DECIMALS[code]!
    : 9
  return {
    code,
    name: code,
    symbol: code,
    decimals: defaultDecimals,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: false,
  }
}

export function usesSuffixSymbol(meta: CurrencyMetadata): boolean {
  return meta.kind === 'VIRTUAL' || wordSymbolPattern.test(meta.symbol)
}

export function currencyDecimalsFor(
  currency: CurrencyCode,
  catalog?: CurrencyCatalog
): number {
  return resolveCurrencyMetadata(currency, catalog).decimals
}

export function currencySymbolFor(
  currency: CurrencyCode,
  catalog?: CurrencyCatalog
): string {
  return resolveCurrencyMetadata(currency, catalog).symbol
}

export function currencyDisplayName(meta: CurrencyMetadata): string {
  return Object.hasOwn(LOCALIZED_CURRENCY_NAMES, meta.code)
    ? LOCALIZED_CURRENCY_NAMES[meta.code]!
    : meta.name
}

export function currencyUnitLabel(
  currency: CurrencyCode,
  catalog?: CurrencyCatalog
): string {
  const meta = resolveCurrencyMetadata(currency, catalog)
  return meta.kind === 'VIRTUAL' ? meta.symbol : meta.code
}

export function currencyBadgeLabel(
  currency: CurrencyCode,
  catalog?: CurrencyCatalog
): string {
  const meta = resolveCurrencyMetadata(currency, catalog)
  return meta.symbol === meta.code ? meta.code : `${meta.code} (${meta.symbol})`
}

export function currencySelectLabel(meta: CurrencyMetadata): string {
  const displayName = currencyDisplayName(meta)
  if (meta.code === 'POINTS') return `POINTS (${displayName})`
  if (meta.symbol === meta.code) return `${meta.code} (${displayName})`
  return `${meta.code} (${meta.symbol} ${displayName})`
}

export function groupThousands(decimal: string): string {
  const negative = decimal.startsWith('-')
  const [integer, fraction] = (negative ? decimal.slice(1) : decimal).split('.')
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`
}

export function formatWithCurrencySymbol(
  formattedNumber: string,
  currency: CurrencyCode,
  options?: {
    prefix?: string
    catalog?: CurrencyCatalog
    unitSuffix?: string
  }
): string {
  const meta = resolveCurrencyMetadata(currency, options?.catalog)
  const prefix = options?.prefix ?? ''
  const unit = options?.unitSuffix ? ` / ${options.unitSuffix}` : ''
  if (usesSuffixSymbol(meta)) {
    return `${prefix}${formattedNumber} ${meta.symbol}${unit}`
  }
  return `${prefix}${meta.symbol}${formattedNumber}${unit}`
}

export function atomsToDecimal(
  atoms: string | bigint,
  currency: CurrencyCode,
  catalog?: CurrencyCatalog
): string {
  const decimals = currencyDecimalsFor(currency, catalog)
  return formatAtomsToDecimal(atoms, { decimals, trimTrailingZeros: true })
}

export function formatAtomsNumeric(
  atoms: string | bigint | null | undefined,
  currency: CurrencyCode,
  options?: {
    minDecimals?: number
    fixedDecimals?: number
    catalog?: CurrencyCatalog
  }
): string {
  if (atoms === null || atoms === undefined) return '—'
  if (typeof atoms === 'string' && !atomsPattern.test(atoms)) return '—'
  const decimals = currencyDecimalsFor(currency, options?.catalog)
  const raw =
    options?.fixedDecimals !== undefined
      ? formatAtomsToDecimal(atoms, {
          decimals,
          fixedDecimals: options.fixedDecimals,
        })
      : formatAtomsToDecimal(atoms, {
          decimals,
          trimTrailingZeros: true,
          minDecimals: Math.min(decimals, options?.minDecimals ?? 2),
        })
  return groupThousands(raw)
}

export function formatCurrencyAtoms(
  atoms: string | bigint | null | undefined,
  currency: CurrencyCode,
  options?: {
    minDecimals?: number
    fixedDecimals?: number
    showSign?: boolean
    catalog?: CurrencyCatalog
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
  return formatWithCurrencySymbol(formatted, currency, {
    prefix,
    catalog: options?.catalog,
  })
}

export const formatAtoms = formatCurrencyAtoms

export function decimalToAtoms(
  value: string,
  currency: CurrencyCode,
  rule: AmountRule = {},
  catalog?: CurrencyCatalog
): string {
  const decimals = currencyDecimalsFor(currency, catalog)
  return parseDecimalToAtoms(value.trim(), { decimals, ...rule })
}

export function isValidCurrencyAmount(
  value: string,
  currency: CurrencyCode,
  rule: AmountRule = {},
  catalog?: CurrencyCatalog
): boolean {
  try {
    const decimals = currencyDecimalsFor(currency, catalog)
    parseDecimalToAtoms(value.trim(), { decimals, ...rule })
    return true
  } catch {
    return false
  }
}

export function isNegativeAtoms(atoms: string): boolean {
  return atoms.startsWith('-')
}

export function atomsShare(atoms: string, maximum: string): number {
  const value = BigInt(atoms)
  const limit = BigInt(maximum)
  if (value <= 0n || limit <= 0n) return 0
  return Math.min(100, Number((value * 1000n) / limit) / 10)
}

export function formatFiatCents(
  cents: number,
  fiatCurrency: CurrencyCode,
  catalog?: CurrencyCatalog
): string {
  const meta = resolveCurrencyMetadata(fiatCurrency, catalog)
  const minorDigits = Math.max(0, Math.min(4, meta.minor_digits))
  const negative = cents < 0
  const abs = Math.abs(Math.trunc(cents))
  const divisor = 10 ** minorDigits
  const whole = Math.floor(abs / divisor).toString()
  const decimal =
    minorDigits > 0
      ? `${whole}.${String(abs % divisor).padStart(minorDigits, '0')}`
      : whole
  const grouped = groupThousands(decimal)
  return formatWithCurrencySymbol(grouped, fiatCurrency, {
    prefix: negative ? '-' : '',
    catalog,
  })
}

export function parseFiatToCents(raw: string, minorDigits = 2): number | null {
  const digits = Math.max(0, Math.min(4, Math.trunc(minorDigits)))
  const trimmed = raw.trim()
  const pattern =
    digits === 0
      ? /^(\d{1,9})$/
      : new RegExp(`^(\\d{1,7})(?:\\.(\\d{1,${digits}}))?$`)
  const match = pattern.exec(trimmed)
  if (!match) return null
  const whole = Number(match[1])
  const frac = digits > 0 ? Number((match[2] ?? '').padEnd(digits, '0')) : 0
  const cents = whole * 10 ** digits + frac
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > 1_000_000_000) {
    return null
  }
  return cents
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

export function formatDisplayRateNumber(value: number): string {
  if (value === 0) return '0.00'
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  if (abs >= 1) {
    return `${sign}${groupThousands(
      abs
        .toFixed(4)
        .replace(/0+$/, '')
        .replace(/\.$/, '')
        .replace(/^(\d+)$/, '$1.00')
        .replace(/\.(\d)$/, '.$10')
    )}`
  }
  if (abs >= 0.01) {
    return `${sign}${abs
      .toFixed(4)
      .replace(/0+$/, '')
      .replace(/\.$/, '')
      .replace(/^(0\.\d)$/, '$10')}`
  }
  const exp = Math.floor(Math.log10(abs))
  const decimals = Math.min(20, Math.max(6, -exp + 2))
  return `${sign}${abs.toFixed(decimals).replace(/0+$/, '').replace(/\.$/, '')}`
}

export function formatPerMillionRate(
  raw: string | undefined,
  currency: CurrencyCode,
  catalog?: CurrencyCatalog
): string {
  const value = parseRatePerMillionNumber(raw)
  if (value === null) return '—'
  return formatWithCurrencySymbol(formatDisplayRateNumber(value), currency, {
    catalog,
    unitSuffix: '1M',
  })
}

export function formatPerUnitRate(
  raw: string | undefined,
  currency: CurrencyCode,
  unitLabel: string,
  catalog?: CurrencyCatalog
): string {
  const value = parseRatePerMillionNumber(raw)
  if (value === null) return '—'
  return formatWithCurrencySymbol(formatDisplayRateNumber(value), currency, {
    catalog,
    unitSuffix: unitLabel,
  })
}

export function formatFxRateSnapshot(
  snapshot: string | null | undefined,
  baseCurrency: string,
  quoteCurrency: string
): string | null {
  if (!snapshot) return null
  const trimmed = snapshot.trim()
  if (!trimmed) return null
  const slash = trimmed.indexOf('/')
  if (slash > 0) {
    const numStr = trimmed.slice(0, slash).trim()
    const denStr = trimmed.slice(slash + 1).trim()
    if (/^[1-9][0-9]*$/.test(numStr) && /^[1-9][0-9]*$/.test(denStr)) {
      const reduced = reduceRational(BigInt(numStr), BigInt(denStr))
      const exactText = formatDecimalRational(reduced)
      if (!exactText.includes('/')) {
        return `1 ${baseCurrency} = ${groupThousands(exactText)} ${quoteCurrency}`
      }
      const approx = Number(numStr) / Number(denStr)
      if (Number.isFinite(approx) && approx > 0) {
        return `1 ${baseCurrency} ≈ ${formatDisplayRateNumber(approx)} ${quoteCurrency} (${reduced.numerator}/${reduced.denominator})`
      }
      return `1 ${baseCurrency} = ${reduced.numerator}/${reduced.denominator} ${quoteCurrency}`
    }
  }
  const numeric = Number(trimmed)
  if (Number.isFinite(numeric) && numeric > 0) {
    return `1 ${baseCurrency} = ${formatDisplayRateNumber(numeric)} ${quoteCurrency}`
  }
  return `1 ${baseCurrency} = ${trimmed} ${quoteCurrency}`
}
