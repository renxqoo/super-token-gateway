import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'

type TableSkeletonProps = {
  rows?: number
  className?: string
}

export function TableSkeleton({ rows = 5, className }: TableSkeletonProps) {
  return (
    <div
      role='status'
      aria-label='加载中'
      className={cn('token-card overflow-hidden p-5', className)}
    >
      <div className='space-y-3'>
        <Skeleton className='h-4 w-48 rounded-md bg-[var(--bg-surface-muted)]' />
        <div className='space-y-2.5 pt-1'>
          {Array.from({ length: rows }).map((_, index) => (
            <Skeleton
              key={index}
              className='h-11 w-full rounded-lg bg-[var(--bg-surface-subtle)]'
            />
          ))}
        </div>
      </div>
    </div>
  )
}
