import { Info } from 'lucide-react'
import { type EffectiveFxRateInfo, type EffectiveFxSummary } from '@/api/ops'
import { formatDateTime } from '@/lib/datetime'
import { formatRationalDisplay } from '@/lib/pricing'
import { Badge } from '@/components/ui/badge'

function formatFxSourceMeta(source: EffectiveFxRateInfo['source']): {
  label: string
  variant: 'secondary' | 'outline'
} {
  if (source === 'fx_rate_versions') {
    return { label: '汇率版本表', variant: 'secondary' }
  }
  if (source === 'fallback') {
    return { label: '兜底配置', variant: 'outline' }
  }
  return { label: '未配置', variant: 'outline' }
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
    <div className='mt-4 space-y-2 rounded-md border bg-muted/30 p-3 text-xs'>
      <div className='flex items-center gap-1.5 font-medium text-foreground'>
        <Info className='size-3.5 shrink-0 text-primary' />
        <span>当前生效核心汇率（以「币种与汇率」为准）</span>
      </div>
      <div className='grid gap-2 sm:grid-cols-2'>
        <div className='flex flex-wrap items-center justify-between gap-2 rounded border bg-background px-3 py-2'>
          <div>
            <div className='font-mono font-semibold text-foreground'>
              1 USD = {pointsRate.decimal} POINTS
            </div>
            {effectiveFx.usd_to_points.effective_from && (
              <div className='text-[11px] text-muted-foreground'>
                生效于{' '}
                {formatDateTime(effectiveFx.usd_to_points.effective_from)}
              </div>
            )}
          </div>
          <Badge variant={pointsSource.variant}>{pointsSource.label}</Badge>
        </div>
        <div className='flex flex-wrap items-center justify-between gap-2 rounded border bg-background px-3 py-2'>
          <div>
            <div className='font-mono font-semibold text-foreground'>
              {cnyRate ? `1 USD = ${cnyRate.decimal} CNY` : 'USD → CNY 未配置'}
            </div>
            {cnyEntry?.effective_from ? (
              <div className='text-[11px] text-muted-foreground'>
                生效于 {formatDateTime(cnyEntry.effective_from)}
              </div>
            ) : (
              <div className='text-[11px] text-muted-foreground'>
                请在「币种与汇率」发布法币汇率版本
              </div>
            )}
          </div>
          <Badge variant={cnySource.variant}>{cnySource.label}</Badge>
        </div>
      </div>
      <p className='text-[11px] text-muted-foreground'>
        修改「每 1 USD 对应积分数」并保存后，系统将自动发布一条新的 USD → POINTS
        汇率版本，确保定价、充值与报表换算统一口径；USD → CNY
        及其他法币汇率请在「币种与汇率」页面统一维护。
      </p>
    </div>
  )
}
