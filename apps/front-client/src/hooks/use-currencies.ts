import { useEffect, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { currenciesApi } from '@/api'
import { type CurrencyView } from '@/api/currencies'
import { useCurrencyStore } from '@/stores/currency-store'
import {
  BUILTIN_CURRENCY_LIST,
  resolveCurrencyMetadata,
  type CurrencyMetadata,
} from '@/lib/money'

const fallbackCurrencies: CurrencyView[] = BUILTIN_CURRENCY_LIST.map(
  (item) => ({
    ...item,
    created_at: '',
  })
)

export function useCurrencies() {
  const setCurrencies = useCurrencyStore((state) => state.setCurrencies)
  const storeByCode = useCurrencyStore((state) => state.byCode)

  const query = useQuery({
    queryKey: ['client-currencies'],
    queryFn: () => currenciesApi.listClientCurrencies(),
    staleTime: 60_000,
  })

  useEffect(() => {
    if (query.data?.items && query.data.items.length > 0) {
      setCurrencies(query.data.items)
    }
  }, [query.data, setCurrencies])

  const currencies = useMemo(() => {
    const items = query.data?.items
    if (items && items.length > 0) return items
    return fallbackCurrencies
  }, [query.data])

  const byCode = useMemo(() => {
    const map: Record<string, CurrencyView> = { ...storeByCode }
    for (const item of currencies) {
      map[item.code.toUpperCase()] = item
    }
    return map
  }, [currencies, storeByCode])

  const settlementCurrencies = useMemo(() => {
    const enabled = currencies.filter((item) => item.settlement_enabled)
    return enabled.length > 0 ? enabled : fallbackCurrencies
  }, [currencies])

  const fiatPaymentCurrencies = useMemo(() => {
    const enabled = currencies.filter((item) => item.fiat_payment_enabled)
    return enabled.length > 0
      ? enabled
      : fallbackCurrencies.filter((item) => item.fiat_payment_enabled)
  }, [currencies])

  return {
    currencies,
    settlementCurrencies,
    fiatPaymentCurrencies,
    byCode,
    getCurrency: (code: string): CurrencyMetadata =>
      resolveCurrencyMetadata(code, byCode),
    loading: query.isPending,
    error: query.error,
    refetch: () => {
      void query.refetch()
    },
  }
}
