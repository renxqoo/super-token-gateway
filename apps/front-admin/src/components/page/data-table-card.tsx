import { type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { EmptyState } from './empty-state'

type DataTableCardProps = {
  children: ReactNode
  isEmpty?: boolean
  emptyTitle?: string
  emptyDescription?: string
  emptyAction?: ReactNode
  footerLeft?: ReactNode
  total?: number
  countLabel?: string
  hasPrev?: boolean
  hasNext?: boolean
  onPrev?: () => void
  onNext?: () => void
  className?: string
}

export function DataTableCard({
  children,
  isEmpty = false,
  emptyTitle,
  emptyDescription,
  emptyAction,
  footerLeft,
  total,
  countLabel,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  className,
}: DataTableCardProps) {
  const showPagination = onPrev !== undefined || onNext !== undefined
  const showFooter =
    footerLeft !== undefined ||
    total !== undefined ||
    countLabel !== undefined ||
    showPagination

  if (isEmpty) {
    return (
      <EmptyState
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
        className={className}
      />
    )
  }

  return (
    <div className={cn('token-card overflow-hidden', className)}>
      {children}
      {showFooter && (
        <div className='flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-4 py-2.5 text-[12px] text-[var(--text-muted)]'>
          <div className='font-mono-tabular flex items-center gap-2'>
            {footerLeft}
            {countLabel ??
              (total !== undefined ? `共 ${total.toLocaleString()} 条` : null)}
          </div>
          {showPagination && (
            <div className='flex items-center gap-1.5'>
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={!hasPrev}
                onClick={onPrev}
              >
                上一页
              </Button>
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={!hasNext}
                onClick={onNext}
              >
                下一页
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
