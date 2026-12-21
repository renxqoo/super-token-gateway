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
  showSign,
  minDecimals,
  className,
}: AmountProps) {
  const resolved = resolveSettlementCurrency(currency)
  const text = formatCurrencyAtoms(atoms, resolved, {
    ...(showSign !== undefined ? { showSign } : {}),
    ...(minDecimals !== undefined ? { minDecimals } : {}),
  })
  const negative =
    typeof atoms === 'bigint'
      ? atoms < 0n
      : typeof atoms === 'string' && isNegativeAtoms(atoms)
  return (
    <span
      className={cn(
        'whitespace-nowrap tabular-nums',
        negative && 'text-destructive',
        className
      )}
    >
      {text}
    </span>
  )
}
