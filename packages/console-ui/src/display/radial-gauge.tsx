import { cn } from '../lib/utils'

export type GaugeTone = 'brand' | 'success' | 'info' | 'warning' | 'danger'

const STROKE_COLORS: Record<GaugeTone, string> = {
  brand: 'var(--chart-series-1)',
  success: 'var(--chart-series-3)',
  info: 'var(--chart-series-2)',
  warning: 'var(--chart-series-4)',
  danger: 'var(--status-danger)',
}

const SUBLABEL_COLORS: Record<GaugeTone | 'muted', string> = {
  brand: 'text-[var(--brand-text)]',
  success: 'text-[var(--status-success)]',
  info: 'text-[var(--status-info)]',
  warning: 'text-[var(--status-warning)]',
  danger: 'text-[var(--status-danger)]',
  muted: 'text-[var(--text-muted)]',
}

export type RadialGaugeProps = {
  percent: number
  label: string
  ratio: string
  sublabel?: string
  sublabelTone?: GaugeTone | 'muted'
  tone?: GaugeTone
  className?: string
}

export function RadialGauge({
  percent,
  label,
  ratio,
  sublabel,
  sublabelTone = 'muted',
  tone = 'brand',
  className,
}: RadialGaugeProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)))
  const radius = 19
  const circumference = 2 * Math.PI * radius
  const dash = (clamped / 100) * circumference

  return (
    <div
      className={cn(
        'flex items-center gap-3 rounded-xl bg-[var(--bg-surface-subtle)] p-3',
        className
      )}
    >
      <svg
        className='size-12 shrink-0'
        viewBox='0 0 48 48'
        aria-label={`${label} ${clamped}%`}
      >
        <circle
          cx='24'
          cy='24'
          r={radius}
          fill='none'
          stroke='var(--chart-grid-strong)'
          strokeWidth='5'
        />
        <circle
          cx='24'
          cy='24'
          r={radius}
          fill='none'
          stroke={STROKE_COLORS[tone]}
          strokeWidth='5'
          strokeLinecap='round'
          strokeDasharray={`${dash.toFixed(1)} ${circumference.toFixed(1)}`}
          transform='rotate(-90 24 24)'
        />
        <text
          x='24'
          y='27'
          textAnchor='middle'
          fill='var(--text-primary)'
          fontSize='10.5'
          fontWeight='700'
          fontFamily='JetBrains Mono, monospace'
        >
          {clamped}%
        </text>
      </svg>
      <div className='min-w-0'>
        <div className='text-[12px] font-medium whitespace-nowrap text-[var(--text-muted)]'>
          {label}
        </div>
        <div className='font-mono-tabular text-[13px] font-bold whitespace-nowrap text-[var(--text-primary)]'>
          {ratio}
        </div>
        {sublabel && (
          <div
            className={cn(
              'truncate text-[11.5px] font-medium',
              SUBLABEL_COLORS[sublabelTone]
            )}
          >
            {sublabel}
          </div>
        )}
      </div>
    </div>
  )
}
