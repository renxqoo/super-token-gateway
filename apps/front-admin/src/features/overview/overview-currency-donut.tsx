import {
  formatCurrencyAtoms,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { type CurrencyRollupSummary } from '@/api/ops'
import {
  computeCurrencyDonutSlices,
  formatCompactCenterTotal,
  formatReportingEquivalent,
  type CurrencyDonutSlice,
} from './overview-currency-donut-helpers'

type OverviewCurrencyDonutProps = {
  revenueByCurrency: Record<string, CurrencyRollupSummary>
  reportingCurrency: string
  reportingTotalAtoms: string
  registry: CurrencyRegistry
}

export function OverviewCurrencyDonut({
  revenueByCurrency,
  reportingCurrency,
  reportingTotalAtoms,
  registry,
}: OverviewCurrencyDonutProps) {
  const slices = computeCurrencyDonutSlices(
    revenueByCurrency,
    reportingCurrency,
    registry
  )
  const radius = 66
  const circumference = 2 * Math.PI * radius
  const formattedTotal = formatCompactCenterTotal(
    reportingTotalAtoms,
    reportingCurrency,
    registry
  )

  const arcs = slices.reduce<
    (CurrencyDonutSlice & { dash: number; offset: number })[]
  >((acc, slice) => {
    const prevOffset =
      acc.length > 0
        ? acc[acc.length - 1]!.offset - acc[acc.length - 1]!.dash
        : 0
    const share = slice.sharePct / 100
    acc.push({
      ...slice,
      dash: share * circumference,
      offset: prevOffset,
    })
    return acc
  }, [])

  return (
    <div className='token-card flex h-full flex-col justify-between p-6'>
      <div>
        <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
          多币种净营收构成
        </h2>
        <p className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
          按 {reportingCurrency} 汇率统一折算占比，并保留原币种实收与退款净额
        </p>
      </div>

      <div className='my-3 flex items-center justify-center'>
        <svg
          className='size-[176px]'
          viewBox='0 0 180 180'
          role='img'
          aria-label='多币种净营收占比环形图'
        >
          <circle
            cx='90'
            cy='90'
            r={radius}
            fill='none'
            stroke='var(--chart-grid)'
            strokeWidth='20'
          />
          {arcs.map((arc) => (
            <circle
              key={arc.code}
              cx='90'
              cy='90'
              r={radius}
              fill='none'
              stroke={arc.color}
              strokeWidth='20'
              strokeDasharray={`${arc.dash.toFixed(2)} ${circumference.toFixed(2)}`}
              strokeDashoffset={arc.offset.toFixed(2)}
              transform='rotate(-90 90 90)'
            />
          ))}
          <text
            x='90'
            y='84'
            textAnchor='middle'
            fill='var(--text-muted)'
            fontSize='11.5'
            fontWeight='500'
          >
            折算总计
          </text>
          <text
            x='90'
            y='106'
            textAnchor='middle'
            fill='var(--text-primary)'
            fontSize={
              formattedTotal.length <= 7
                ? '20'
                : formattedTotal.length <= 10
                  ? '16'
                  : formattedTotal.length <= 13
                    ? '13'
                    : '11.5'
            }
            fontWeight='700'
            letterSpacing='-0.03em'
            fontFamily='Inter, sans-serif'
          >
            {formattedTotal}
          </text>
        </svg>
      </div>

      {arcs.length === 0 ? (
        <div className='border-t border-[var(--border-subtle)] pt-3 text-center text-[12px] text-[var(--text-muted)]'>
          暂无多币种计费流水
        </div>
      ) : (
        <div className='space-y-2.5 border-t border-[var(--border-subtle)] pt-3'>
          {arcs.map((arc) => {
            const showConverted =
              arc.code !== reportingCurrency && arc.reportingAtoms !== null
            return (
              <div
                key={arc.code}
                className='flex items-center justify-between gap-2 text-[12.5px]'
              >
                <div className='flex items-center gap-2'>
                  <span
                    className='size-2.5 shrink-0 rounded-full'
                    style={{ backgroundColor: arc.color }}
                  />
                  <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                    {arc.code}
                  </span>
                  <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                    ({arc.sharePct.toFixed(1)}%)
                  </span>
                </div>
                <div className='text-right'>
                  <div className='font-mono-tabular flex flex-wrap items-center justify-end gap-1 font-semibold text-[var(--text-primary)]'>
                    <span>
                      {formatCurrencyAtoms(
                        arc.summary.net_revenue_atoms,
                        arc.code,
                        {
                          registry,
                        }
                      )}
                    </span>
                    {showConverted && (
                      <span className='text-[11.5px] font-normal text-[var(--text-muted)]'>
                        ≈{' '}
                        {formatReportingEquivalent(
                          arc.reportingAtoms!,
                          reportingCurrency,
                          registry
                        )}
                      </span>
                    )}
                  </div>
                  <div className='font-mono-tabular text-[11px] text-[var(--text-muted)]'>
                    退款{' '}
                    {formatCurrencyAtoms(arc.summary.refunded_atoms, arc.code, {
                      registry,
                    })}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
