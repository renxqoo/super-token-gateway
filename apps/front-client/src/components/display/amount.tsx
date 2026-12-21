import { type SettlementCurrency } from '@gateway/kernel'
import {
  formatCurrencyAtoms,
  isNegativeAtoms,
  resolveSettlementCurrency,
} from '@/lib/money'
import { cn } from '@/lib/utils'

type AmountProps = {
  atoms: string | bigint | null | undefined
  currency?: SettlementCurrency | string | null
  showSign?: boolean
  minDecimals?: number
  className?: string
}

export function Amount({
  atoms,
  currency,
  showSign = false,
  minDecimals,
  className,
}: AmountProps) {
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
      })}
    </span>
  )
}
