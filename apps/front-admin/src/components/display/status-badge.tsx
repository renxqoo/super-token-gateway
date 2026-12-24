import { statusMeta, type StatusDomain, type Tone } from '@/lib/status'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'

const toneClasses: Record<Tone, string> = {
  success:
    'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]',
  warning:
    'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  danger:
    'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  info: 'border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info)]',
  neutral:
    'border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]',
}

const dotClasses: Record<Tone, string> = {
  success: 'bg-[var(--status-success)]',
  warning: 'bg-[var(--status-warning)]',
  danger: 'bg-[var(--status-danger)]',
  info: 'bg-[var(--status-info)]',
  neutral: 'bg-[var(--text-muted)]',
}

type StatusBadgeProps = {
  domain: StatusDomain
  value: string | boolean | null | undefined
  title?: string
  dot?: boolean
  className?: string
}

export function StatusBadge({
  domain,
  value,
  title,
  dot = false,
  className,
}: StatusBadgeProps) {
  if (value === null || value === undefined) {
    return <span className='text-[var(--text-muted)]'>—</span>
  }
  const { label, tone } = statusMeta(domain, String(value))
  return (
    <Badge
      variant='outline'
      className={cn(toneClasses[tone], className)}
      title={title}
    >
      {dot && (
        <span
          aria-hidden='true'
          className={cn('size-1.5 shrink-0 rounded-full', dotClasses[tone])}
        />
      )}
      {label}
    </Badge>
  )
}
