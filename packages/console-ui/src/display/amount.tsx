import { type SettlementCurrency } from '@gateway/kernel'
import {
  useCurrencyRegistry,
  type CurrencyCatalog,
} from '../lib/currency-registry'
import {
  formatCurrencyAtoms,
  isNegativeAtoms,
  resolveSettlementCurrency,
  splitMicroDecimals,
} from '../lib/money'
import { cn } from '../lib/utils'

export type AmountProps = {
  atoms: string | bigint | null | undefined
  currency?: SettlementCurrency | string | null
  registry?: CurrencyCatalog
  currencies?: CurrencyCatalog
  showSign?: boolean
  minDecimals?: number
  fixedDecimals?: number
  splitMicroDecimals?: boolean
  className?: string
}

export function Amount({
  atoms,
  currency,
  registry,
  currencies,
  showSign = false,
  minDecimals,
  fixedDecimals,
  splitMicroDecimals: shouldSplit = false,
  className,
}: AmountProps) {
  const syncedRegistry = useCurrencyRegistry()
  const effectiveCatalog = registry ?? currencies ?? syncedRegistry
  const resolved = resolveSettlementCurrency(currency)
  const formatted = formatCurrencyAtoms(atoms, resolved, {
    registry: effectiveCatalog,
    showSign,
    ...(minDecimals !== undefined ? { minDecimals } : {}),
    ...(fixedDecimals !== undefined ? { fixedDecimals } : {}),
  })
  const negative =
    typeof atoms === 'bigint'
      ? atoms < 0n
      : typeof atoms === 'string' && isNegativeAtoms(atoms)
  const parts = shouldSplit ? splitMicroDecimals(formatted) : null

  return (
    <span
      title={parts ? formatted : undefined}
      className={cn(
        'font-mono-tabular whitespace-nowrap',
        negative && 'text-[var(--status-danger)]',
        className
      )}
    >
      {parts ? (
        <>
          {parts.lead}
          <span className='text-[0.62em] font-medium text-[var(--text-muted)]'>
            {parts.tail}
          </span>
          {parts.suffix}
        </>
      ) : (
        formatted
      )}
    </span>
  )
}
