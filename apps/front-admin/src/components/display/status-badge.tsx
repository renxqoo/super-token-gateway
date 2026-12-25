import {
  StatusBadge as SharedStatusBadge,
  ToneBadge,
  type ToneBadgeProps,
} from '@gateway/console-ui/display/status-badge'
import { statusMeta, type StatusDomain } from '@/lib/status'

export { ToneBadge, type ToneBadgeProps }

export type StatusBadgeProps = {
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
  return (
    <SharedStatusBadge
      domain={domain}
      value={value}
      resolve={statusMeta}
      title={title}
      dot={dot}
      className={className}
    />
  )
}
