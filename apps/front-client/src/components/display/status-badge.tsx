import { statusMeta, type StatusDomain, type Tone } from '@/lib/status'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'

const toneClasses: Record<Tone, string> = {
  success:
    'border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
  warning:
    'border-amber-600/30 bg-amber-500/10 text-amber-800 dark:text-amber-300',
  danger: 'border-red-600/30 bg-red-500/10 text-red-800 dark:text-red-300',
  info: 'border-sky-600/30 bg-sky-500/10 text-sky-800 dark:text-sky-300',
  neutral: 'bg-muted text-muted-foreground',
}

type StatusBadgeProps = {
  domain: StatusDomain
  value: string | boolean | null | undefined
  title?: string
}

export function StatusBadge({ domain, value, title }: StatusBadgeProps) {
  if (value === null || value === undefined)
    return <span className='text-muted-foreground'>—</span>
  const { label, tone } = statusMeta(domain, String(value))
  return (
    <Badge variant='outline' className={cn(toneClasses[tone])} title={title}>
      {label}
    </Badge>
  )
}
