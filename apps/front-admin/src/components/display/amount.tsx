import { useSyncExternalStore } from 'react'
import { type SettlementCurrency } from '@gateway/kernel'
import {
  formatCurrencyAtoms,
  getCurrencyRegistrySnapshot,
  isNegativeAtoms,
  resolveSettlementCurrency,
  subscribeCurrencyRegistry,
  type CurrencyRegistry,
} from '@/lib/money'
import { cn } from '@/lib/utils'

type AmountProps = {
  atoms: string | bigint | null | undefined
  currency?: SettlementCurrency | string | null
  showSign?: boolean
  minDecimals?: number
  registry?: CurrencyRegistry
  className?: string
}

export function Amount({
  atoms,
  currency,
  showSign,
  minDecimals,
  registry,
  className,
}: AmountProps) {
  const syncedRegistry = useSyncExternalStore(
    subscribeCurrencyRegistry,
    getCurrencyRegistrySnapshot
  )
  const resolved = resolveSettlementCurrency(currency)
  const text = formatCurrencyAtoms(atoms, resolved, {
    registry: registry ?? syncedRegistry,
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
        'font-mono-tabular whitespace-nowrap',
        negative && 'text-[var(--status-danger)]',
        className
      )}
    >
      {text}
    </span>
  )
}
