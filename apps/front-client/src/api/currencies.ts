import { http } from './client'

export type CurrencyKind = 'FIAT' | 'VIRTUAL'

export type CurrencyView = {
  code: string
  name: string
  symbol: string
  decimals: number
  minor_digits: number
  kind: CurrencyKind
  settlement_enabled: boolean
  fiat_payment_enabled: boolean
  created_at: string
}

export function listClientCurrencies() {
  return http.get<{ items: CurrencyView[] }>('/currencies')
}

export const currenciesApi = {
  listClientCurrencies,
}
