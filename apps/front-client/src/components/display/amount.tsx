import { type SettlementCurrency } from '@gateway/kernel'
import { useCurrencyStore } from '@/stores/currency-store'
import {
  formatCurrencyAtoms,
  isNegativeAtoms,
  resolveSettlementCurrency,
  type CurrencyCatalog,
} from '@/lib/money'
import { cn } from '@/lib/utils'

type AmountProps = {
  atoms: string | bigint | null | undefined
  currency?: SettlementCurrency | string | null
  currencies?: CurrencyCatalog
  showSign?: boolean
  minDecimals?: number
  className?: string
}

export function Amount({
  atoms,
  currency,
  currencies,
  showSign = false,
  minDecimals,
  className,
}: AmountProps) {
  const storeByCode = useCurrencyStore((state) => state.byCode)
  const catalog = currencies ?? storeByCode
  const resolvedCurrency = resolveSettlementCurrency(currency)
  const rawString =
    typeof atoms === 'bigint' ? atoms.toString() : (atoms ?? null)
  const negative = rawString !== null && isNegativeAtoms(rawString)

  return (
    <span
      className={cn(
        'whitespace-nowrap tabular-nums',
        negative && 'text-destructive',
        className
      )}
    >
      {formatCurrencyAtoms(atoms, resolvedCurrency, {
        showSign,
        minDecimals,
        catalog,
      })}
    </span>
  )
}
