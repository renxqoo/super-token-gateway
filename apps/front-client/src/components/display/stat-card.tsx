import { type ReactNode } from 'react'
import { cn } from '@/lib/utils'

type BadgeTone = 'brand' | 'success' | 'warning' | 'danger' | 'neutral' | 'info'

const BADGE_CLASSES: Record<BadgeTone, string> = {
  brand: 'bg-[var(--brand-soft)] text-[var(--brand-on-soft)]',
  success: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  warning: 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  danger: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  info: 'bg-[var(--status-info-bg)] text-[var(--status-info)]',
  neutral: 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]',
}

type StatCardProps = {
  label: string
  value: ReactNode
  badge?: ReactNode
  badgeTone?: BadgeTone
  hint?: ReactNode
  className?: string
}

export function StatCard({
  label,
  value,
  badge,
  badgeTone = 'neutral',
  hint,
  className,
}: StatCardProps) {
  return (
    <div
      className={cn(
        'kpi-card flex flex-col justify-between gap-2 p-5',
        className
      )}
    >
      <div className='flex items-center justify-between gap-2'>
        <span className='text-[12.5px] font-medium whitespace-nowrap text-[var(--text-muted)]'>
          {label}
        </span>
        {badge && (
          <span
            className={cn(
              'font-mono-tabular inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
              BADGE_CLASSES[badgeTone]
            )}
          >
            {badge}
          </span>
        )}
      </div>
      <div className='font-kpi-tabular py-0.5 text-[24px] leading-tight font-bold break-words text-[var(--text-primary)] xl:text-[26px]'>
        {value}
      </div>
      {hint && (
        <div className='text-[12px] leading-relaxed text-[var(--text-muted)]'>
          {hint}
        </div>
      )}
    </div>
  )
}
