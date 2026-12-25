import { cn } from '../lib/utils'

export type SplitBarSegment = {
  key: string
  label: string
  amount: number
  displayValue: string
  color: string
}

export type SplitBarProps = {
  segments: readonly SplitBarSegment[]
  className?: string
}

export function SplitBar({ segments, className }: SplitBarProps) {
  const total = segments.reduce((sum, seg) => sum + Math.max(0, seg.amount), 0)
  const visible = segments.filter((seg) => seg.amount > 0)

  return (
    <div className={cn('space-y-2', className)}>
      <div className='flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface-muted)]'>
        {total > 0 ? (
          visible.map((seg) => (
            <div
              key={seg.key}
              className='h-full transition-all'
              style={{
                width: `${(seg.amount / total) * 100}%`,
                backgroundColor: seg.color,
              }}
              title={`${seg.label}: ${seg.displayValue}`}
            />
          ))
        ) : (
          <div className='h-full w-full bg-[var(--bg-surface-muted)]' />
        )}
      </div>
      <div className='flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]'>
        {segments.map((seg) => (
          <span
            key={seg.key}
            className='inline-flex items-center gap-1.5 whitespace-nowrap text-[var(--text-secondary)]'
          >
            <span
              className='size-2 shrink-0 rounded-full'
              style={{ backgroundColor: seg.color }}
            />
            <span>{seg.label}</span>
            <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
              {seg.displayValue}
            </span>
          </span>
        ))}
      </div>
    </div>
  )
}
