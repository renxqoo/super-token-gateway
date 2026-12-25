import { type ReactNode } from 'react'
import { cn } from '../lib/utils'

export type DetailListProps = {
  items: { label: string; value: ReactNode }[]
  columns?: 2 | 3 | 4
  className?: string
}

const COLUMN_CLASSES = {
  2: 'sm:grid-cols-2',
  3: 'sm:grid-cols-3',
  4: 'sm:grid-cols-2 lg:grid-cols-4',
}

export function DetailList({ items, columns = 2, className }: DetailListProps) {
  return (
    <dl
      className={cn('grid gap-x-6 gap-y-3', COLUMN_CLASSES[columns], className)}
    >
      {items.map(({ label, value }) => (
        <div key={label} className='min-w-0'>
          <dt className='text-[12px] font-medium text-[var(--text-muted)]'>
            {label}
          </dt>
          <dd className='mt-0.5 text-[13px] font-medium break-words text-[var(--text-primary)]'>
            {value ?? '—'}
          </dd>
        </div>
      ))}
    </dl>
  )
}
