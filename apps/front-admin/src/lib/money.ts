import {
  currencyDecimals,
  DEFAULT_CURRENCY_DECIMALS,
  formatAtomsToDecimal,
  isSettlementCurrency,
  parseDecimalToAtoms,
  type CurrencyDecimalsMap,
  type SettlementCurrency,
} from '@gateway/kernel'

export type CurrencyMeta = {
  readonly code: string
  readonly name: string
  readonly symbol: string
  readonly decimals: number
  readonly minor_digits: number
  readonly kind: 'FIAT' | 'VIRTUAL'
  readonly settlement_enabled: boolean
  readonly fiat_payment_enabled: boolean
}

export type CurrencyRegistry = Readonly<Record<string, CurrencyMeta>>

export type AmountRule = {
  allowZero?: boolean
  allowNegative?: boolean
  decimals?: number
  registry?: CurrencyRegistry
}

export const DEFAULT_CURRENCIES: readonly CurrencyMeta[] = [
  {
    code: 'USD',
    name: 'US Dollar',
    symbol: '$',
    decimals: DEFAULT_CURRENCY_DECIMALS.USD,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: true,
  },
  {
    code: 'CNY',
    name: 'Chinese Yuan',
    symbol: '¥',
    decimals: DEFAULT_CURRENCY_DECIMALS.CNY,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: true,
  },
  {
    code: 'POINTS',
    name: 'Service Points',
    symbol: 'pts',
    decimals: DEFAULT_CURRENCY_DECIMALS.POINTS,
    minor_digits: 0,
    kind: 'VIRTUAL',
    settlement_enabled: true,
    fiat_payment_enabled: false,
  },
]

export const DEFAULT_CURRENCY_REGISTRY: CurrencyRegistry = Object.fromEntries(
  DEFAULT_CURRENCIES.map((item) => [item.code, item])
)

let activeCurrencyRegistry: CurrencyRegistry = DEFAULT_CURRENCY_REGISTRY
const registryListeners = new Set<() => void>()

export function subscribeCurrencyRegistry(listener: () => void): () => void {
  registryListeners.add(listener)
  return () => {
    registryListeners.delete(listener)
  }
}

export function getCurrencyRegistrySnapshot(): CurrencyRegistry {
  return activeCurrencyRegistry
}

export function syncCurrencyRegistry(items: readonly CurrencyMeta[]): void {
  const next: Record<string, CurrencyMeta> = { ...DEFAULT_CURRENCY_REGISTRY }
  for (const item of items) {
    next[item.code] = {
      code: item.code,
      name: item.name,
      symbol: item.symbol,
      decimals: item.decimals,
      minor_digits: item.minor_digits,
      kind: item.kind,
      settlement_enabled: item.settlement_enabled,
      fiat_payment_enabled: item.fiat_payment_enabled,
    }
  }
  const prevKeys = Object.keys(activeCurrencyRegistry)
  const nextKeys = Object.keys(next)
  const unchanged =
    prevKeys.length === nextKeys.length &&
    nextKeys.every((key) => {
      const a = activeCurrencyRegistry[key]
      const b = next[key]
      return (
        a !== undefined &&
        b !== undefined &&
        a.name === b.name &&
        a.symbol === b.symbol &&
        a.decimals === b.decimals &&
        a.minor_digits === b.minor_digits &&
        a.kind === b.kind &&
        a.settlement_enabled === b.settlement_enabled &&
        a.fiat_payment_enabled === b.fiat_payment_enabled
      )
    })
  if (unchanged) return
  activeCurrencyRegistry = next
  for (const listener of registryListeners) listener()
}

export function resetCurrencyRegistry(): void {
  activeCurrencyRegistry = DEFAULT_CURRENCY_REGISTRY
  for (const listener of registryListeners) listener()
}

const atomsPattern = /^-?(0|[1-9][0-9]*)$/

export function getCurrencyMeta(
  currency: string,
  registry?: CurrencyRegistry
): CurrencyMeta | undefined {
  const source = registry ?? activeCurrencyRegistry
  const code = currency.trim().toUpperCase()
  return Object.hasOwn(source, code) ? source[code] : undefined
}

export function buildDecimalsMap(
  registry?: CurrencyRegistry
): CurrencyDecimalsMap {
  const source = registry ?? activeCurrencyRegistry
  const map: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS }
  for (const meta of Object.values(source)) {
    map[meta.code] = meta.decimals
  }
  return map
}

export function resolveSettlementCurrency(
  value: string | null | undefined
): SettlementCurrency {
  const normalized = typeof value === 'string' ? value.trim().toUpperCase() : ''
  return isSettlementCurrency(normalized) ? normalized : 'USD'
}

export function currencyDecimalsFor(
  currency: SettlementCurrency,
  registry?: CurrencyRegistry
): number {
  const meta = getCurrencyMeta(currency, registry)
  if (meta) return meta.decimals
  const decimalsMap = buildDecimalsMap(registry)
  try {
    return currencyDecimals(currency, decimalsMap)
  } catch {
    return 9
  }
}

export function currencySymbolFor(
  currency: SettlementCurrency,
  registry?: CurrencyRegistry
): string {
  const meta = getCurrencyMeta(currency, registry)
  if (meta) return meta.symbol
  return currency
}

function isPrefixCurrencySymbol(
  meta: CurrencyMeta | undefined,
  symbol: string
): boolean {
  if (meta?.kind === 'VIRTUAL') return false
  return !/^[A-Za-z0-9\s]+$/.test(symbol)
}

export function currencyUnitLabel(
  currency: SettlementCurrency,
  registry?: CurrencyRegistry
): string {
  const meta = getCurrencyMeta(currency, registry)
  if (meta?.kind === 'VIRTUAL') return meta.symbol
  return currency
}

export function currencyBadgeLabel(
  currency: SettlementCurrency,
  registry?: CurrencyRegistry
): string {
  const decimals = currencyDecimalsFor(currency, registry)
  return `${currency} (${decimals}位)`
}

export function formatCurrencyOptionLabel(meta: CurrencyMeta): string {
  return `${meta.code} (${meta.symbol}) · ${meta.name}`
}

export function formatCurrencyShortLabel(meta: CurrencyMeta): string {
  return `${meta.code} (${meta.symbol})`
}

export function groupThousands(decimal: string): string {
  const negative = decimal.startsWith('-')
  const [integer, fraction] = (negative ? decimal.slice(1) : decimal).split('.')
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`
}

export function atomsToDecimal(
  atoms: string | bigint,
  currency: SettlementCurrency,
  options?: { decimals?: number; registry?: CurrencyRegistry }
): string {
  const decimals =
    options?.decimals ?? currencyDecimalsFor(currency, options?.registry)
  return formatAtomsToDecimal(atoms, { decimals, trimTrailingZeros: true })
}

export function formatAtomsNumeric(
  atoms: string | bigint | null | undefined,
  currency: SettlementCurrency,
  options?: {
    minDecimals?: number
    fixedDecimals?: number
    decimals?: number
    registry?: CurrencyRegistry
  }
): string {
  if (atoms === null || atoms === undefined) return '—'
  if (typeof atoms === 'string' && !atomsPattern.test(atoms)) return '—'
  const decimals =
    options?.decimals ?? currencyDecimalsFor(currency, options?.registry)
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
  currency: SettlementCurrency,
  options?: {
    minDecimals?: number
    fixedDecimals?: number
    showSign?: boolean
    decimals?: number
    symbol?: string
    registry?: CurrencyRegistry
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
  const meta = getCurrencyMeta(currency, options?.registry)
  const symbol = options?.symbol ?? meta?.symbol ?? currency
  if (isPrefixCurrencySymbol(meta, symbol)) {
    return `${prefix}${symbol}${formatted}`
  }
  return `${prefix}${formatted} ${symbol}`
}

export function decimalToAtoms(
  value: string,
  currency: SettlementCurrency,
  rule: AmountRule = {}
): string {
  const decimals = rule.decimals ?? currencyDecimalsFor(currency, rule.registry)
  return parseDecimalToAtoms(value.trim(), {
    decimals,
    ...(rule.allowZero !== undefined ? { allowZero: rule.allowZero } : {}),
    ...(rule.allowNegative !== undefined
      ? { allowNegative: rule.allowNegative }
      : {}),
  })
}

export function isValidCurrencyAmount(
  value: string,
  currency: SettlementCurrency,
  rule: AmountRule = {}
): boolean {
  try {
    decimalToAtoms(value, currency, rule)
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
  fiatCurrency: string,
  registry?: CurrencyRegistry
): string {
  const meta = getCurrencyMeta(fiatCurrency, registry)
  const minorDigits = meta?.minor_digits ?? 2
  const divisor = 10 ** minorDigits
  const negative = cents < 0
  const abs = Math.abs(Math.trunc(cents))
  const whole = Math.floor(abs / divisor).toString()
  const decimalStr =
    minorDigits === 0
      ? whole
      : `${whole}.${String(abs % divisor).padStart(minorDigits, '0')}`
  const grouped = groupThousands(decimalStr)
  const symbol = meta?.symbol ?? fiatCurrency
  if (isPrefixCurrencySymbol(meta, symbol)) {
    return `${negative ? '-' : ''}${symbol}${grouped}`
  }
  return `${negative ? '-' : ''}${grouped} ${symbol}`
}

export function parseFiatToCents(raw: string, minorDigits = 2): number | null {
  const trimmed = raw.trim()
  const pattern =
    minorDigits === 0
      ? /^(\d{1,9})$/
      : new RegExp(`^(\\d{1,7})(?:\\.(\\d{1,${minorDigits}}))?$`)
  const match = pattern.exec(trimmed)
  if (!match) return null
  const whole = Number(match[1])
  const frac =
    minorDigits === 0 ? 0 : Number((match[2] ?? '').padEnd(minorDigits, '0'))
  const cents = whole * 10 ** minorDigits + frac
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
    const [numStr, denStr] = trimmed.split('/')
    const num = Number(numStr)
    const den = Number(denStr)
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null
    return num / den
  }
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : null
}

function formatRateMagnitude(value: number): string {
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
      .replace(/\.(\d)$/, '.$10')}`
  }
  const exp = Math.floor(Math.log10(abs))
  const decimals = Math.min(20, Math.max(6, -exp + 2))
  return `${sign}${abs.toFixed(decimals).replace(/0+$/, '').replace(/\.$/, '')}`
}

export function formatRateWithCurrency(
  raw: string | undefined,
  currency: SettlementCurrency = 'USD',
  unitSuffix = '1M',
  registry?: CurrencyRegistry
): string {
  const value = parseRatePerMillionNumber(raw)
  if (value === null) return '—'
  const formatted = formatRateMagnitude(value)
  const meta = getCurrencyMeta(currency, registry)
  const symbol = meta?.symbol ?? currency
  if (isPrefixCurrencySymbol(meta, symbol)) {
    return `${symbol}${formatted} / ${unitSuffix}`
  }
  return `${formatted} ${symbol} / ${unitSuffix}`
}

export function formatPerMillionRate(
  raw: string | undefined,
  currency: SettlementCurrency = 'USD',
  registry?: CurrencyRegistry
): string {
  return formatRateWithCurrency(raw, currency, '1M', registry)
}

export function formatBpsMultiplier(bps: number): string {
  return `${(bps / 10_000).toFixed(2)}x`
}

export function formatBpsPercent(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`
}
