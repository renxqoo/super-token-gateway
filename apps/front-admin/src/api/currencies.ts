import { http } from './client'
import { segment } from './shared'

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

export type CreateCurrencyInput = {
  code: string
  name: string
  symbol: string
  decimals: number
  minor_digits?: number
  kind: CurrencyKind
  settlement_enabled?: boolean
  fiat_payment_enabled?: boolean
}

export type UpdateCurrencyInput = {
  name?: string
  symbol?: string
  decimals?: number
  minor_digits?: number
  settlement_enabled?: boolean
  fiat_payment_enabled?: boolean
}

export type FxRateVersionView = {
  id: string
  base_currency: string
  quote_currency: string
  rate_numerator: string
  rate_denominator: string
  effective_from: string
  effective_to: string | null
  cancelled_at: string | null
  source_digest: string
  created_at: string
}

export type CreateFxRateVersionInput = {
  base_currency: string
  quote_currency: string
  rate_numerator: string
  rate_denominator: string
  effective_from?: string
  effective_to?: string | null
}

export type FxRateVersionsQuery = {
  base_currency?: string
  quote_currency?: string
  include_cancelled?: boolean
  limit?: number
}

export const currenciesApi = {
  listCurrencies: () => http.get<{ items: CurrencyView[] }>('/currencies'),
  createCurrency: (body: CreateCurrencyInput) =>
    http.post<{ currency: CurrencyView }>('/currencies', body),
  updateCurrency: (code: string, body: UpdateCurrencyInput) =>
    http.patch<{ currency: CurrencyView }>(
      `/currencies/${segment(code)}`,
      body
    ),
  deleteCurrency: (code: string) =>
    http.delete<{ deleted: boolean; code: string }>(
      `/currencies/${segment(code)}`
    ),
  listFxRates: (query?: FxRateVersionsQuery) =>
    http.get<{ items: FxRateVersionView[] }>('/fx-rates', query),
  createFxRate: (body: CreateFxRateVersionInput) =>
    http.post<{ fx_rate: FxRateVersionView }>('/fx-rates', body),
  cancelFxRate: (fxRateId: string, body?: { reason?: string }) =>
    http.post<{ fx_rate: FxRateVersionView }>(
      `/fx-rates/${segment(fxRateId)}/cancel`,
      body && typeof body === 'object' ? body : {}
    ),
}
