import { type ReactNode } from 'react'
import { cn } from '@/lib/utils'

type DetailListProps = {
  items: { label: string; value: ReactNode }[]
  className?: string
}

export function DetailList({ items, className }: DetailListProps) {
  return (
    <dl className={cn('grid gap-x-6 gap-y-3 sm:grid-cols-2', className)}>
      {items.map(({ label, value }) => (
        <div key={label} className='min-w-0'>
          <dt className='text-xs text-muted-foreground'>{label}</dt>
          <dd className='mt-0.5 text-sm break-words'>{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  )
}
