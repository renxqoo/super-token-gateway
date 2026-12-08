import {
  billingUnitLabel,
  formatAtoms,
  formatCompactAtoms,
  isNegativeAtoms,
} from '@/lib/money'
import { cn } from '@/lib/utils'

type AmountProps = {
  atoms: string | null | undefined
  currency?: string | null
  compact?: boolean
  className?: string
}

export function Amount({ atoms, currency, compact, className }: AmountProps) {
  const exact = formatAtoms(atoms)
  const shown = compact ? formatCompactAtoms(atoms) : exact
  const showTitle = compact && shown !== exact
  return (
    <span
      title={
        showTitle
          ? `${exact}${currency ? ` ${billingUnitLabel(currency)}` : ''}`
          : undefined
      }
      className={cn(
        'whitespace-nowrap tabular-nums',
        atoms && isNegativeAtoms(atoms) && 'text-destructive',
        className
      )}
    >
      {shown}
      {atoms && currency && (
        <span className='ms-1 text-xs text-muted-foreground'>
          {billingUnitLabel(currency)}
        </span>
      )}
    </span>
  )
}
