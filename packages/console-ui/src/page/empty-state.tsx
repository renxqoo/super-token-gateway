import { type ReactNode } from 'react'
import { Search } from 'lucide-react'
import { cn } from '../lib/utils'

export type EmptyStateProps = {
  icon?: ReactNode
  title?: string
  description?: string
  action?: ReactNode
  className?: string
}

export function EmptyState({
  icon,
  title = '暂无匹配数据',
  description = '当前筛选条件下未找到记录',
  action,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-12 text-center',
        className
      )}
    >
      <div className='flex size-10 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]'>
        {icon ?? <Search className='size-4' />}
      </div>
      <div className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
        {title}
      </div>
      {description && (
        <div className='max-w-md text-[12px] text-[var(--text-muted)]'>
          {description}
        </div>
      )}
      {action && <div className='mt-2'>{action}</div>}
    </div>
  )
}
