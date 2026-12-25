import {
  STATUS_DOT_CLASSES,
  STATUS_TONE_CLASSES,
  type StatusMeta,
  type Tone,
} from '../lib/status'
import { cn } from '../lib/utils'
import { Badge } from '../ui/badge'

export type ToneBadgeProps = {
  tone: Tone
  label: string
  title?: string
  dot?: boolean
  className?: string
}

export function ToneBadge({
  tone,
  label,
  title,
  dot = false,
  className,
}: ToneBadgeProps) {
  return (
    <Badge
      variant='outline'
      className={cn(STATUS_TONE_CLASSES[tone], className)}
      title={title}
    >
      {dot && (
        <span
          aria-hidden='true'
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            STATUS_DOT_CLASSES[tone]
          )}
        />
      )}
      {label}
    </Badge>
  )
}

export type StatusBadgeProps<TDomain extends string> = {
  domain: TDomain
  value: string | boolean | null | undefined
  resolve: (domain: TDomain, value: string) => StatusMeta
  title?: string
  dot?: boolean
  className?: string
}

export function StatusBadge<TDomain extends string>({
  domain,
  value,
  resolve,
  title,
  dot = false,
  className,
}: StatusBadgeProps<TDomain>) {
  if (value === null || value === undefined) {
    return <span className='text-[var(--text-muted)]'>—</span>
  }
  const { label, tone } = resolve(domain, String(value))
  return (
    <ToneBadge
      tone={tone}
      label={label}
      title={title}
      dot={dot}
      className={className}
    />
  )
}
