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
  splitMicroDecimals?: boolean
  className?: string
}

function splitMicroFraction(formatted: string): {
  lead: string
  tail: string
  suffix: string
} | null {
  const match = /^([^.]+\.\d{2})(\d+)(.*)$/.exec(formatted)
  if (!match || !match[2]) return null
  return {
    lead: match[1]!,
    tail: match[2]!,
    suffix: match[3] ?? '',
  }
}

export function Amount({
  atoms,
  currency,
  currencies,
  showSign = false,
  minDecimals,
  splitMicroDecimals = false,
  className,
}: AmountProps) {
  const storeByCode = useCurrencyStore((state) => state.byCode)
  const catalog = currencies ?? storeByCode
  const resolvedCurrency = resolveSettlementCurrency(currency)
  const rawString =
    typeof atoms === 'bigint' ? atoms.toString() : (atoms ?? null)
  const negative = rawString !== null && isNegativeAtoms(rawString)
  const formatted = formatCurrencyAtoms(atoms, resolvedCurrency, {
    showSign,
    minDecimals,
    catalog,
  })
  const parts = splitMicroDecimals ? splitMicroFraction(formatted) : null

  return (
    <span
      title={parts ? formatted : undefined}
      className={cn(
        'whitespace-nowrap tabular-nums',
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
