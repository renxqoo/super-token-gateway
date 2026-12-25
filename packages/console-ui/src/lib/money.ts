import {
  currencyDecimals,
  DEFAULT_CURRENCY_DECIMALS,
  formatAtomsToDecimal,
  formatDecimalRational,
  isSettlementCurrency,
  parseDecimalToAtoms,
  reduceRational,
  type CurrencyCode,
  type CurrencyDecimalsMap,
  type SettlementCurrency,
} from '@gateway/kernel'
import {
  getCurrencyMeta,
  getCurrencyRegistrySnapshot,
  resolveCurrencyMetadata,
  type CurrencyCatalog,
  type CurrencyRegistryEntry,
} from './currency-registry'

export {
  BUILTIN_CURRENCY_LIST,
  BUILTIN_CURRENCY_MAP,
  DEFAULT_CURRENCIES,
  DEFAULT_CURRENCY_REGISTRY,
  getCurrencyMeta,
  getCurrencyRegistrySnapshot,
  resetCurrencyRegistry,
  resolveCurrencyMetadata,
  setCurrencyRegistry,
  subscribeCurrencyRegistry,
  syncCurrencyRegistry,
  toCurrencyMap,
  type CurrencyCatalog,
  type CurrencyMeta,
  type CurrencyMetadata,
  type CurrencyRegistry,
  type CurrencyRegistryEntry,
  type CurrencyRegistryMap,
} from './currency-registry'

export type AmountRule = {
  allowZero?: boolean
  allowNegative?: boolean
  decimals?: number
  registry?: CurrencyCatalog
  catalog?: CurrencyCatalog
}

const LOCALIZED_CURRENCY_NAMES: Readonly<Record<string, string>> = {
  CNY: '人民币',
  USD: '美元',
  POINTS: '积分',
}

const atomsPattern = /^-?(0|[1-9][0-9]*)$/
const wordSymbolPattern = /^[A-Za-z0-9\s]+$/

export function buildDecimalsMap(
  catalog?: CurrencyCatalog
): CurrencyDecimalsMap {
  const map: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS }
  for (const meta of Object.values(getCurrencyRegistrySnapshot())) {
    map[meta.code] = meta.decimals
  }
  if (catalog) {
    if (Array.isArray(catalog)) {
      for (const meta of catalog) map[meta.code.toUpperCase()] = meta.decimals
    } else if ('code' in catalog && typeof catalog.code === 'string') {
      const entry = catalog as CurrencyRegistryEntry
      map[entry.code.toUpperCase()] = entry.decimals
    } else {
      for (const meta of Object.values(
        catalog as Readonly<Record<string, CurrencyRegistryEntry>>
      )) {
        map[meta.code.toUpperCase()] = meta.decimals
      }
    }
  }
  return map
}

export function resolveSettlementCurrency(
  value: string | null | undefined
): SettlementCurrency {
  const normalized = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return normalized && isSettlementCurrency(normalized) ? normalized : 'USD'
}

export function usesSuffixSymbol(
  meta: Pick<CurrencyRegistryEntry, 'kind' | 'symbol'>
): boolean {
  return meta.kind === 'VIRTUAL' || wordSymbolPattern.test(meta.symbol)
}

export function currencyDecimalsFor(
  currency: CurrencyCode | string,
  catalog?: CurrencyCatalog
): number {
  const meta = getCurrencyMeta(currency, catalog)
  if (meta) return meta.decimals
  const decimalsMap = buildDecimalsMap(catalog)
  try {
    return currencyDecimals(currency, decimalsMap)
  } catch {
    return 9
  }
}

export function currencySymbolFor(
  currency: CurrencyCode | string,
  catalog?: CurrencyCatalog
): string {
  return resolveCurrencyMetadata(currency, catalog).symbol
}

export function currencyDisplayName(meta: CurrencyRegistryEntry): string {
  return Object.hasOwn(LOCALIZED_CURRENCY_NAMES, meta.code)
    ? LOCALIZED_CURRENCY_NAMES[meta.code]!
    : meta.name
}

export function currencyUnitLabel(
  currency: CurrencyCode | string,
  catalog?: CurrencyCatalog
): string {
  const meta = resolveCurrencyMetadata(currency, catalog)
  return meta.kind === 'VIRTUAL' ? meta.symbol : meta.code
}

export function currencyBadgeLabel(
  currency: CurrencyCode | string,
  catalog?: CurrencyCatalog
): string {
  const meta = resolveCurrencyMetadata(currency, catalog)
  return meta.symbol === meta.code ? meta.code : `${meta.code} (${meta.symbol})`
}

export function currencyPrecisionBadgeLabel(
  currency: CurrencyCode | string,
  catalog?: CurrencyCatalog
): string {
  const decimals = currencyDecimalsFor(currency, catalog)
  return `${currency} (${decimals}位)`
}

export function currencySelectLabel(meta: CurrencyRegistryEntry): string {
  const displayName = currencyDisplayName(meta)
  if (meta.code === 'POINTS') return `POINTS (${displayName})`
  if (meta.symbol === meta.code) return `${meta.code} (${displayName})`
  return `${meta.code} (${meta.symbol} ${displayName})`
}

export function formatCurrencyOptionLabel(meta: CurrencyRegistryEntry): string {
  return `${meta.code} (${meta.symbol}) · ${meta.name}`
}

export function formatCurrencyShortLabel(meta: CurrencyRegistryEntry): string {
  return `${meta.code} (${meta.symbol})`
}

export function groupThousands(decimal: string): string {
  const negative = decimal.startsWith('-')
  const [integer, fraction] = (negative ? decimal.slice(1) : decimal).split('.')
  const grouped = integer!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`
}

export function formatWithCurrencySymbol(
  formattedNumber: string,
  currency: CurrencyCode | string,
  options?: {
    prefix?: string
    symbol?: string
    catalog?: CurrencyCatalog
    registry?: CurrencyCatalog
    unitSuffix?: string
  }
): string {
  const effectiveCatalog = options?.registry ?? options?.catalog
  const meta = resolveCurrencyMetadata(currency, effectiveCatalog)
  const symbol = options?.symbol ?? meta.symbol
  const prefix = options?.prefix ?? ''
  const unit = options?.unitSuffix ? ` / ${options.unitSuffix}` : ''
  if (usesSuffixSymbol({ kind: meta.kind, symbol })) {
    return `${prefix}${formattedNumber} ${symbol}${unit}`
  }
  return `${prefix}${symbol}${formattedNumber}${unit}`
}

export function splitMicroDecimals(formatted: string): {
  lead: string
  tail: string
  suffix: string
} | null {
  const match = /^([^.]+\.\d{2})(\d+)(.*)$/.exec(formatted)
  if (!match || !match[2]) return null
  return {
    lead: match[1]!,
    tail: match[2]!,
    suffix: match[3] ?? '',
  }
}

type AtomsToDecimalOptions =
  | CurrencyCatalog
  | {
      decimals?: number
      registry?: CurrencyCatalog
      catalog?: CurrencyCatalog
    }

function isAtomsDecimalOptionsObject(
  value: AtomsToDecimalOptions | undefined
): value is {
  decimals?: number
  registry?: CurrencyCatalog
  catalog?: CurrencyCatalog
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  if ('code' in value && typeof value.code === 'string') return false
  return 'decimals' in value || 'registry' in value || 'catalog' in value
}

export function atomsToDecimal(
  atoms: string | bigint,
  currency: CurrencyCode | string,
  options?: AtomsToDecimalOptions
): string {
  const decimals = isAtomsDecimalOptionsObject(options)
    ? (options.decimals ??
      currencyDecimalsFor(currency, options.registry ?? options.catalog))
    : currencyDecimalsFor(currency, options)
  return formatAtomsToDecimal(atoms, { decimals, trimTrailingZeros: true })
}

export function formatAtomsNumeric(
  atoms: string | bigint | null | undefined,
  currency: CurrencyCode | string,
  options?: {
    minDecimals?: number
    fixedDecimals?: number
    decimals?: number
    registry?: CurrencyCatalog
    catalog?: CurrencyCatalog
  }
): string {
  if (atoms === null || atoms === undefined) return '—'
  if (typeof atoms === 'string' && !atomsPattern.test(atoms)) return '—'
  const effectiveCatalog = options?.registry ?? options?.catalog
  const decimals =
    options?.decimals ?? currencyDecimalsFor(currency, effectiveCatalog)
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
  currency: CurrencyCode | string,
  options?: {
    minDecimals?: number
    fixedDecimals?: number
    showSign?: boolean
    decimals?: number
    symbol?: string
    registry?: CurrencyCatalog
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
    symbol: options?.symbol,
    registry: options?.registry,
    catalog: options?.catalog,
  })
}

export const formatAtoms = formatCurrencyAtoms

export function formatUsdAtoms(
  atoms: string | bigint | null | undefined,
  options?: {
    minDecimals?: number
    fixedDecimals?: number
    showSign?: boolean
    registry?: CurrencyCatalog
    catalog?: CurrencyCatalog
  }
): string {
  return formatCurrencyAtoms(atoms, 'USD', options)
}

export function decimalToAtoms(
  value: string,
  currency: CurrencyCode | string,
  rule: AmountRule = {},
  catalog?: CurrencyCatalog
): string {
  const effectiveCatalog = rule.registry ?? rule.catalog ?? catalog
  const decimals =
    rule.decimals ?? currencyDecimalsFor(currency, effectiveCatalog)
  return parseDecimalToAtoms(value.trim(), {
    decimals,
    ...(rule.allowZero !== undefined ? { allowZero: rule.allowZero } : {}),
    ...(rule.allowNegative !== undefined
      ? { allowNegative: rule.allowNegative }
      : {}),
  })
}

export const parseCurrencyAmountToAtoms = decimalToAtoms

export function isValidCurrencyAmount(
  value: string,
  currency: CurrencyCode | string,
  rule: AmountRule = {},
  catalog?: CurrencyCatalog
): boolean {
  try {
    decimalToAtoms(value, currency, rule, catalog)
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
  fiatCurrency: CurrencyCode | string,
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

export const formatMinorUnits = formatFiatCents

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

export function parseFiatAllowZeroToCents(
  raw: string,
  minorDigits = 2
): number | null {
  const trimmed = raw.trim()
  if (/^0(?:\.0+)?$/.test(trimmed)) return 0
  return parseFiatToCents(trimmed, minorDigits)
}

export function parseRatePerMillionNumber(
  raw: string | undefined
): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.includes('/')) {
    const parts = trimmed.split('/')
    if (parts.length !== 2) return null
    const numStr = parts[0]!.trim()
    const denStr = parts[1]!.trim()
    if (!numStr || !denStr) return null
    const num = Number(numStr)
    const den = Number(denStr)
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) {
      return null
    }
    return num / den
  }
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : null
}

function trimFixedKeepMin2(fixed: string): string {
  const dot = fixed.indexOf('.')
  if (dot < 0) return `${fixed}.00`
  let end = fixed.length
  const minEnd = dot + 3
  while (end > minEnd && fixed.charCodeAt(end - 1) === 48) {
    end -= 1
  }
  return fixed.slice(0, end)
}

export function formatRateMagnitude(value: number): string {
  if (value === 0) return '0.00'
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  if (abs >= 0.01) {
    return `${sign}${groupThousands(trimFixedKeepMin2(abs.toFixed(4)))}`
  }
  const exp = Math.floor(Math.log10(abs))
  const decimals = Math.min(20, Math.max(6, -exp + 2))
  return `${sign}${abs.toFixed(decimals).replace(/0+$/, '').replace(/\.$/, '')}`
}

export const formatDisplayRateNumber = formatRateMagnitude

export function formatRateWithCurrency(
  raw: string | undefined,
  currency: CurrencyCode | string = 'USD',
  unitSuffix = '1M',
  catalog?: CurrencyCatalog
): string {
  const value = parseRatePerMillionNumber(raw)
  if (value === null) return '—'
  return formatWithCurrencySymbol(formatRateMagnitude(value), currency, {
    catalog,
    unitSuffix,
  })
}

export function formatPerMillionRate(
  raw: string | undefined,
  currency: CurrencyCode | string = 'USD',
  catalog?: CurrencyCatalog
): string {
  return formatRateWithCurrency(raw, currency, '1M', catalog)
}

export const formatRatePerMillion = formatPerMillionRate

export function formatPerUnitRate(
  raw: string | undefined,
  currency: CurrencyCode | string,
  unitLabel: string,
  catalog?: CurrencyCatalog
): string {
  return formatRateWithCurrency(raw, currency, unitLabel, catalog)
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
        return `1 ${baseCurrency} ≈ ${formatRateMagnitude(approx)} ${quoteCurrency} (${reduced.numerator}/${reduced.denominator})`
      }
      return `1 ${baseCurrency} = ${reduced.numerator}/${reduced.denominator} ${quoteCurrency}`
    }
  }
  const numeric = Number(trimmed)
  if (Number.isFinite(numeric) && numeric > 0) {
    return `1 ${baseCurrency} = ${formatRateMagnitude(numeric)} ${quoteCurrency}`
  }
  return `1 ${baseCurrency} = ${trimmed} ${quoteCurrency}`
}

export function formatBpsMultiplier(bps: number): string {
  return `${(bps / 10_000).toFixed(2)}x`
}

export function formatBpsPercent(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`
}
