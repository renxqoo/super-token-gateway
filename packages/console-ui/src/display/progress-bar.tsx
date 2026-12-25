import { type ReactNode } from 'react'
import { cn } from '../lib/utils'

export type ProgressTone = 'auto' | 'brand' | 'success' | 'warning' | 'danger'

function resolveFillColor(percent: number, tone: ProgressTone): string {
  if (tone === 'brand') return 'var(--brand-primary)'
  if (tone === 'success') return 'var(--status-success)'
  if (tone === 'warning') return 'var(--status-warning)'
  if (tone === 'danger') return 'var(--status-danger)'
  if (percent >= 95) return 'var(--status-danger)'
  if (percent >= 75) return 'var(--status-warning)'
  return 'var(--status-success)'
}

export type ProgressBarProps = {
  percent: number
  tone?: ProgressTone
  topLeft?: ReactNode
  topRight?: ReactNode
  bottomLabel?: ReactNode
  ariaLabel?: string
  heightClassName?: string
  className?: string
}

export function ProgressBar({
  percent,
  tone = 'auto',
  topLeft,
  topRight,
  bottomLabel,
  ariaLabel,
  heightClassName = 'h-1.5',
  className,
}: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, percent))
  const fillColor = resolveFillColor(percent, tone)
  const valueNow = Math.round(clamped * 10) / 10

  return (
    <div className={cn('w-full space-y-1', className)}>
      {(topLeft || topRight) && (
        <div className='flex items-center justify-between gap-2 text-[12px]'>
          <span className='font-mono-tabular font-medium text-[var(--text-primary)]'>
            {topLeft}
          </span>
          <span className='font-mono-tabular text-[var(--text-muted)]'>
            {topRight}
          </span>
        </div>
      )}
      <div
        role='progressbar'
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={valueNow}
        aria-label={ariaLabel}
        className={cn(
          'w-full overflow-hidden rounded-full bg-[var(--bg-surface-muted)]',
          heightClassName
        )}
      >
        <div
          className='h-full rounded-full transition-all'
          style={{
            width: `${clamped}%`,
            backgroundColor: fillColor,
          }}
        />
      </div>
      {bottomLabel && (
        <div className='font-mono-tabular text-[11px] text-[var(--text-muted)]'>
          {bottomLabel}
        </div>
      )}
    </div>
  )
}
