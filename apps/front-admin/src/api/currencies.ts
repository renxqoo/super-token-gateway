import { http } from './client'

type CurrencyDetails = {
  name: string
  symbol: string | null
  minor_digits: number
}

export type Currency = CurrencyDetails & { code: string }

export const currenciesApi = {
  list: () => http.get<{ items: Currency[] }>('/currencies'),
  create: (body: Currency) => http.post<Currency>('/currencies', body),
  update: (code: string, body: CurrencyDetails) =>
    http.put<Currency>(`/currencies/${encodeURIComponent(code)}`, body),
  remove: (code: string) =>
    http.delete<void>(`/currencies/${encodeURIComponent(code)}`),
}
