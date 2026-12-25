import { type ReactNode } from 'react'
import { cn } from '../lib/utils'

export type QuickViewItem = {
  key: string
  label: string
  count?: number
  tone?: 'default' | 'danger' | 'warning' | 'success' | 'brand'
  active: boolean
  onClick: () => void
}

const QUICK_VIEW_ACTIVE: Record<NonNullable<QuickViewItem['tone']>, string> = {
  default:
    'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-on-soft)] font-semibold',
  brand:
    'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-on-soft)] font-semibold',
  danger:
    'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)] font-semibold',
  warning:
    'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)] font-semibold',
  success:
    'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)] font-semibold',
}

export type FilterToolbarProps = {
  quickViews?: readonly QuickViewItem[]
  children?: ReactNode
  rightSlot?: ReactNode
  className?: string
}

export function FilterToolbar({
  quickViews,
  children,
  rightSlot,
  className,
}: FilterToolbarProps) {
  return (
    <div className={cn('space-y-3', className)}>
      {quickViews && quickViews.length > 0 && (
        <div className='flex flex-wrap items-center gap-2'>
          {quickViews.map((item) => {
            const tone = item.tone ?? 'default'
            return (
              <button
                key={item.key}
                type='button'
                onClick={item.onClick}
                aria-pressed={item.active}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors',
                  item.active
                    ? QUICK_VIEW_ACTIVE[tone]
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)] hover:text-[var(--text-primary)]'
                )}
              >
                <span>{item.label}</span>
                {item.count !== undefined && (
                  <span className='font-mono-tabular text-[11px] opacity-80'>
                    {item.count}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}
      {(children || rightSlot) && (
        <div className='flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2.5'>
          <div className='flex flex-1 flex-wrap items-center gap-2'>
            {children}
          </div>
          {rightSlot && (
            <div className='flex shrink-0 items-center gap-2'>{rightSlot}</div>
          )}
        </div>
      )}
    </div>
  )
}
