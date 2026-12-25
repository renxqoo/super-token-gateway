import { useSyncExternalStore } from 'react'
import {
  DEFAULT_CURRENCY_DECIMALS,
  isSettlementCurrency,
  type CurrencyCode,
  type SettlementCurrency,
} from '@gateway/kernel'

export type CurrencyRegistryEntry = {
  readonly code: string
  readonly name: string
  readonly symbol: string
  readonly decimals: number
  readonly minor_digits: number
  readonly kind: 'FIAT' | 'VIRTUAL'
  readonly settlement_enabled: boolean
  readonly fiat_payment_enabled: boolean
}

export type CurrencyMeta = CurrencyRegistryEntry
export type CurrencyMetadata = CurrencyRegistryEntry
export type CurrencyRegistryMap = Readonly<
  Record<string, CurrencyRegistryEntry>
>
export type CurrencyRegistry = CurrencyRegistryMap

export type CurrencyCatalog =
  CurrencyRegistryEntry | CurrencyRegistryMap | readonly CurrencyRegistryEntry[]

export const DEFAULT_CURRENCIES: readonly CurrencyRegistryEntry[] = [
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

export const BUILTIN_CURRENCY_LIST = DEFAULT_CURRENCIES

export const DEFAULT_CURRENCY_REGISTRY: CurrencyRegistryMap =
  Object.fromEntries(DEFAULT_CURRENCIES.map((item) => [item.code, item]))

export const BUILTIN_CURRENCY_MAP = DEFAULT_CURRENCY_REGISTRY

let activeCurrencyRegistry: CurrencyRegistryMap = DEFAULT_CURRENCY_REGISTRY
let platformDefaultCurrency: SettlementCurrency | null = null
const registryListeners = new Set<() => void>()

function emitRegistryChange(): void {
  for (const listener of registryListeners) listener()
}

export function subscribeCurrencyRegistry(listener: () => void): () => void {
  registryListeners.add(listener)
  return () => {
    registryListeners.delete(listener)
  }
}

export function getCurrencyRegistrySnapshot(): CurrencyRegistryMap {
  return activeCurrencyRegistry
}

export function getPlatformDefaultCurrencySnapshot(): SettlementCurrency | null {
  return platformDefaultCurrency
}

export function setPlatformDefaultCurrency(
  currency: string | null | undefined
): void {
  const normalized =
    typeof currency === 'string' ? currency.trim().toUpperCase() : ''
  const next =
    normalized && isSettlementCurrency(normalized) ? normalized : null
  if (next === platformDefaultCurrency) return
  platformDefaultCurrency = next
  emitRegistryChange()
}

export function setCurrencyRegistry(
  items: readonly CurrencyRegistryEntry[]
): void {
  const next: Record<string, CurrencyRegistryEntry> = {
    ...DEFAULT_CURRENCY_REGISTRY,
  }
  for (const item of items) {
    const code = item.code.trim().toUpperCase()
    if (!code) continue
    next[code] = {
      code,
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
  emitRegistryChange()
}

export const syncCurrencyRegistry = setCurrencyRegistry

export function resetCurrencyRegistry(): void {
  activeCurrencyRegistry = DEFAULT_CURRENCY_REGISTRY
  platformDefaultCurrency = null
  emitRegistryChange()
}

export function toCurrencyMap(catalog?: CurrencyCatalog): CurrencyRegistryMap {
  if (!catalog) return activeCurrencyRegistry
  if (Array.isArray(catalog)) {
    const map: Record<string, CurrencyRegistryEntry> = {
      ...activeCurrencyRegistry,
    }
    for (const item of catalog) {
      map[item.code.toUpperCase()] = item
    }
    return map
  }
  if ('code' in catalog && typeof catalog.code === 'string') {
    const entry = catalog as CurrencyRegistryEntry
    return {
      ...activeCurrencyRegistry,
      [entry.code.toUpperCase()]: entry,
    }
  }
  return {
    ...activeCurrencyRegistry,
    ...(catalog as CurrencyRegistryMap),
  }
}

export function getCurrencyMeta(
  currency: string,
  catalog?: CurrencyCatalog
): CurrencyRegistryEntry | undefined {
  const code = currency.trim().toUpperCase()
  if (!code) return undefined
  if (catalog) {
    if (Array.isArray(catalog)) {
      const found = catalog.find((item) => item.code.toUpperCase() === code)
      if (found) return found
    } else if ('code' in catalog && typeof catalog.code === 'string') {
      if (catalog.code.toUpperCase() === code) {
        return catalog as CurrencyRegistryEntry
      }
    } else if (Object.hasOwn(catalog, code)) {
      const entry = (catalog as CurrencyRegistryMap)[code]
      if (entry) return entry
    }
  }
  if (Object.hasOwn(activeCurrencyRegistry, code)) {
    return activeCurrencyRegistry[code]
  }
  if (Object.hasOwn(DEFAULT_CURRENCY_REGISTRY, code)) {
    return DEFAULT_CURRENCY_REGISTRY[code]
  }
  return undefined
}

export function resolveCurrencyMetadata(
  currency: CurrencyCode | string,
  catalog?: CurrencyCatalog
): CurrencyRegistryEntry {
  const code = currency.trim().toUpperCase() || 'USD'
  const existing = getCurrencyMeta(code, catalog)
  if (existing) return existing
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

export function useCurrencyRegistry(): CurrencyRegistryMap {
  return useSyncExternalStore(
    subscribeCurrencyRegistry,
    getCurrencyRegistrySnapshot,
    () => DEFAULT_CURRENCY_REGISTRY
  )
}

export function useCurrencyMeta(
  currency: CurrencyCode | string
): CurrencyRegistryEntry {
  const registry = useCurrencyRegistry()
  return resolveCurrencyMetadata(currency, registry)
}

export function usePlatformDefaultCurrency(
  fallback: SettlementCurrency = 'USD'
): SettlementCurrency {
  const configured = useSyncExternalStore(
    subscribeCurrencyRegistry,
    getPlatformDefaultCurrencySnapshot,
    () => null
  )
  return configured ?? fallback
}
