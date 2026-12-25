import { Link } from '@tanstack/react-router'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { ArrowUpRight } from 'lucide-react'
import { type EffectiveFxRateInfo, type EffectiveFxSummary } from '@/api/ops'
import { formatRationalDisplay } from '@/lib/pricing'

function formatFxSourceMeta(source: EffectiveFxRateInfo['source']): {
  label: string
  highlighted: boolean
} {
  if (source === 'fx_rate_versions') {
    return { label: '汇率版本表', highlighted: true }
  }
  if (source === 'fallback') {
    return { label: '兜底配置', highlighted: false }
  }
  return { label: '未配置', highlighted: false }
}

export function EffectiveFxInfoStrip({
  effectiveFx,
}: {
  effectiveFx: EffectiveFxSummary
}) {
  const pointsRate = formatRationalDisplay(
    effectiveFx.usd_to_points.rate_numerator,
    effectiveFx.usd_to_points.rate_denominator
  )
  const pointsSource = formatFxSourceMeta(effectiveFx.usd_to_points.source)
  const cnyEntry = effectiveFx.usd_to_cny
  const cnyRate = cnyEntry
    ? formatRationalDisplay(cnyEntry.rate_numerator, cnyEntry.rate_denominator)
    : null
  const cnySource = formatFxSourceMeta(cnyEntry?.source ?? 'none')

  return (
    <section className='space-y-2.5'>
      <div className='text-[12.5px] font-semibold text-[var(--text-secondary)]'>
        当前生效核心汇率（以「币种与汇率」为准）
      </div>
      <div className='grid grid-cols-1 items-stretch gap-5 sm:grid-cols-2'>
        <div className='token-well flex items-center justify-between gap-4 p-4'>
          <div className='min-w-0 space-y-1'>
            <div className='font-mono-tabular text-[16px] font-bold text-[var(--text-primary)]'>
              1 USD = {pointsRate.decimal} POINTS
            </div>
            <div className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
              {effectiveFx.usd_to_points.effective_from
                ? `积分锚定基准 · 生效于 ${formatDateTime(effectiveFx.usd_to_points.effective_from)}`
                : '积分锚定基准 · 修改下方配置将自动发布新版本'}
            </div>
          </div>
          <Link
            to='/currencies'
            className={cn(
              'btn-nowrap inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold transition-colors',
              pointsSource.highlighted
                ? 'hover-brand-soft border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-on-soft)]'
                : 'hover-surface-muted border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
            )}
          >
            <span>{pointsSource.label}</span>
            <ArrowUpRight className='size-3' aria-hidden='true' />
          </Link>
        </div>

        <div className='token-well flex items-center justify-between gap-4 p-4'>
          <div className='min-w-0 space-y-1'>
            <div className='font-mono-tabular text-[16px] font-bold text-[var(--text-primary)]'>
              {cnyRate ? `1 USD = ${cnyRate.decimal} CNY` : 'USD → CNY 未配置'}
            </div>
            <div className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
              {cnyEntry?.effective_from
                ? `精确有理数 ${cnyEntry.rate_numerator}/${cnyEntry.rate_denominator} · 生效于 ${formatDateTime(cnyEntry.effective_from)}`
                : '请在「币种与汇率」发布法币汇率版本'}
            </div>
          </div>
          <Link
            to='/currencies'
            className={cn(
              'btn-nowrap inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold transition-colors',
              cnySource.highlighted
                ? 'hover-brand-soft border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-on-soft)]'
                : 'hover-surface-muted border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
            )}
          >
            <span>{cnySource.label}</span>
            <ArrowUpRight className='size-3' aria-hidden='true' />
          </Link>
        </div>
      </div>
    </section>
  )
}
