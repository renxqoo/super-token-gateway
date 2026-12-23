import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { currenciesApi, opsApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { type CurrencyView } from '@/api/currencies'
import {
  buildDecimalsMap,
  DEFAULT_CURRENCIES,
  resolveSettlementCurrency,
  syncCurrencyRegistry,
  type CurrencyMeta,
  type CurrencyRegistry,
} from '@/lib/money'

const FALLBACK_VIEWS: CurrencyView[] = DEFAULT_CURRENCIES.map((item) => ({
  ...item,
  created_at: '',
}))

export function useCurrencies(options?: { enabled?: boolean }) {
  const query = useQuery({
    queryKey: ['admin-currencies'],
    queryFn: async () => {
      const response = await currenciesApi.listCurrencies()
      if (response.items.length > 0) {
        syncCurrencyRegistry(response.items)
      }
      return response
    },
    staleTime: 60_000,
    retry: false,
    enabled: options?.enabled ?? true,
  })

  const currencies = useMemo<CurrencyView[]>(() => {
    const items = query.data?.items
    return items && items.length > 0 ? items : FALLBACK_VIEWS
  }, [query.data?.items])

  const registry = useMemo<CurrencyRegistry>(() => {
    const map: Record<string, CurrencyMeta> = {}
    for (const item of DEFAULT_CURRENCIES) map[item.code] = item
    for (const item of currencies) map[item.code] = item
    return map
  }, [currencies])

  const decimalsMap = useMemo(() => buildDecimalsMap(registry), [registry])

  const settlementCurrencies = useMemo(
    () => currencies.filter((item) => item.settlement_enabled),
    [currencies]
  )

  const fiatCurrencies = useMemo(
    () => currencies.filter((item) => item.kind === 'FIAT'),
    [currencies]
  )

  const fiatPaymentCurrencies = useMemo(() => {
    const enabledFiat = currencies.filter(
      (item) => item.kind === 'FIAT' && item.fiat_payment_enabled
    )
    return enabledFiat.length > 0 ? enabledFiat : fiatCurrencies
  }, [currencies, fiatCurrencies])

  return {
    query,
    currencies,
    settlementCurrencies,
    fiatCurrencies,
    fiatPaymentCurrencies,
    registry,
    decimalsMap,
    getCurrency: (code: string) => registry[code.trim().toUpperCase()],
  }
}

export function usePlatformDefaultCurrency(
  fallback: SettlementCurrency = 'USD'
): SettlementCurrency {
  const settingsQuery = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => opsApi.getSettings(),
    staleTime: 60_000,
    retry: false,
  })
  const raw = settingsQuery.data?.settings?.default_settlement_currency
  return typeof raw === 'string' && raw.trim().length > 0
    ? resolveSettlementCurrency(raw)
    : resolveSettlementCurrency(fallback)
}
