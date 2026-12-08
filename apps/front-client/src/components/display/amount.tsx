import { billingUnitLabel, formatAtoms, isNegativeAtoms } from '@/lib/money'
import { cn } from '@/lib/utils'

type AmountProps = {
  atoms: string | null | undefined
  currency?: string | null
  className?: string
}

export function Amount({ atoms, currency, className }: AmountProps) {
  return (
    <span
      className={cn(
        'whitespace-nowrap tabular-nums',
        atoms && isNegativeAtoms(atoms) && 'text-destructive',
        className
      )}
    >
      {formatAtoms(atoms)}
      {atoms && currency && (
        <span className='ms-1 text-xs text-muted-foreground'>
          {billingUnitLabel(currency)}
        </span>
      )}
    </span>
  )
}
