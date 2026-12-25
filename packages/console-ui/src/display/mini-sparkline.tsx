import { cn } from '../lib/utils'
import { buildMonotonePath } from './svg-path'

export type SparklineTone = 'brand' | 'neutral' | 'success' | 'info'

const STROKE_MAP: Record<SparklineTone, string> = {
  brand: 'var(--chart-series-1)',
  neutral: 'var(--chart-series-neutral)',
  success: 'var(--chart-series-3)',
  info: 'var(--chart-series-2)',
}

const FILL_MAP: Record<SparklineTone, string> = {
  brand: 'var(--brand-soft)',
  neutral: 'var(--chart-spark-neutral)',
  success: 'var(--chart-spark-success)',
  info: 'var(--chart-spark-info)',
}

export type MiniSparklineProps = {
  values: readonly number[]
  tone?: SparklineTone
  className?: string
}

export function MiniSparkline({
  values,
  tone = 'brand',
  className,
}: MiniSparklineProps) {
  const safe = values.length >= 2 ? values : [0, 0]
  const min = Math.min(...safe)
  const max = Math.max(...safe)
  const span = max - min || 1
  const width = 76
  const height = 28
  const padX = 2
  const padTop = 4
  const padBottom = 4
  const usableW = width - padX * 2
  const usableH = height - padTop - padBottom

  const coords = safe.map((value, index) => {
    const x = padX + (index / (safe.length - 1)) * usableW
    const y =
      max === min
        ? height - padBottom - 4
        : padTop + (1 - (value - min) / span) * usableH
    return { x, y }
  })

  const linePath = buildMonotonePath(coords, {
    minY: padTop,
    maxY: height - padBottom,
  })
  const areaPath = `${linePath} L${coords[coords.length - 1]!.x.toFixed(1)} ${height} L${coords[0]!.x.toFixed(1)} ${height} Z`

  return (
    <svg
      className={cn('h-[18px] w-[54px] shrink-0', className)}
      viewBox={`0 0 ${width} ${height}`}
      fill='none'
      aria-hidden='true'
    >
      <path d={areaPath} fill={FILL_MAP[tone]} />
      <path
        d={linePath}
        stroke={STROKE_MAP[tone]}
        strokeWidth='2.2'
        strokeLinecap='round'
        strokeLinejoin='round'
      />
    </svg>
  )
}
