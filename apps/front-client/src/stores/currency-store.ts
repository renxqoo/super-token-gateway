import { create } from 'zustand'
import { type CurrencyView } from '@/api/currencies'
import { BUILTIN_CURRENCY_LIST } from '@/lib/money'

const defaultItems: CurrencyView[] = BUILTIN_CURRENCY_LIST.map((item) => ({
  ...item,
  created_at: '',
}))

function indexCurrencies(
  items: readonly CurrencyView[]
): Record<string, CurrencyView> {
  const map: Record<string, CurrencyView> = {}
  for (const item of defaultItems) {
    map[item.code] = item
  }
  for (const item of items) {
    map[item.code.toUpperCase()] = item
  }
  return map
}

type CurrencyStoreState = {
  items: CurrencyView[]
  byCode: Record<string, CurrencyView>
  loaded: boolean
  setCurrencies: (items: CurrencyView[]) => void
  reset: () => void
}

export const useCurrencyStore = create<CurrencyStoreState>((set) => ({
  items: defaultItems,
  byCode: indexCurrencies(defaultItems),
  loaded: false,
  setCurrencies: (items) => {
    const next = items.length > 0 ? items : defaultItems
    set({
      items: next,
      byCode: indexCurrencies(next),
      loaded: true,
    })
  },
  reset: () =>
    set({
      items: defaultItems,
      byCode: indexCurrencies(defaultItems),
      loaded: false,
    }),
}))
