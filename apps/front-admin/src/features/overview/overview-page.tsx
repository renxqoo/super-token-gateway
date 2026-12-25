import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi, quickstartApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { StatCard } from '@gateway/console-ui/display/stat-card'
import {
  atomsToDecimal,
  formatCurrencyAtoms,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Skeleton } from '@gateway/console-ui/ui/skeleton'
import { AlertTriangle, Calendar, Rocket } from 'lucide-react'
import { useCurrencies } from '@/hooks/use-currencies'
import { PageLayout } from '@/components/page/page-layout'
import { OverviewActionItems } from './overview-action-items'
import { OverviewAnalyticsPanel } from './overview-analytics-panel'
import { OverviewComboChart } from './overview-combo-chart'
import { OverviewCurrencyDonut } from './overview-currency-donut'

function isoDateDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
}

function computeMarginPercent(
  revenueAtoms: string,
  marginAtoms: string
): string | null {
  const rev = BigInt(revenueAtoms)
  const margin = BigInt(marginAtoms)
  if (rev <= 0n) return null
  const bps = Number((margin * 10_000n) / rev)
  return `${(bps / 100).toFixed(1)}%`
}

function computeRatioPercent(
  partAtoms: string,
  totalAtoms: string
): string | null {
  const total = BigInt(totalAtoms)
  if (total <= 0n) return null
  const bps = Number((BigInt(partAtoms) * 10_000n) / total)
  return `${(bps / 100).toFixed(1)}%`
}

function OverviewSkeleton() {
  return (
    <div role='status' aria-label='加载经营概览数据' className='space-y-6'>
      <section
        aria-label='核心指标加载骨架'
        className='grid gap-5 sm:grid-cols-2 xl:grid-cols-4'
      >
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            data-slot='overview-kpi-skeleton'
            className='kpi-card flex flex-col justify-between gap-3 p-5'
          >
            <div className='flex items-center justify-between gap-2'>
              <Skeleton className='h-4 w-28 rounded-md bg-[var(--bg-surface-muted)]' />
              <Skeleton className='h-5 w-14 rounded-full bg-[var(--bg-surface-subtle)]' />
            </div>
            <Skeleton className='h-8 w-36 rounded-md bg-[var(--bg-surface-muted)]' />
            <div className='flex items-center justify-between gap-2 pt-1'>
              <Skeleton className='h-3.5 w-32 rounded bg-[var(--bg-surface-subtle)]' />
              <Skeleton className='h-7 w-20 rounded bg-[var(--bg-surface-subtle)]' />
            </div>
          </div>
        ))}
      </section>

      <section
        aria-label='趋势与多币种图表加载骨架'
        className='grid grid-cols-12 items-stretch gap-5'
      >
        <div
          data-slot='overview-chart-skeleton'
          className='token-card col-span-12 space-y-4 p-6 xl:col-span-8'
        >
          <div className='flex items-center justify-between gap-2'>
            <div className='space-y-1.5'>
              <Skeleton className='h-5 w-44 rounded-md bg-[var(--bg-surface-muted)]' />
              <Skeleton className='h-3.5 w-64 rounded bg-[var(--bg-surface-subtle)]' />
            </div>
            <Skeleton className='h-7 w-32 rounded-lg bg-[var(--bg-surface-subtle)]' />
          </div>
          <Skeleton className='h-[280px] w-full rounded-xl bg-[var(--bg-surface-subtle)]' />
        </div>

        <div
          data-slot='overview-chart-skeleton'
          className='token-card col-span-12 flex flex-col justify-between gap-4 p-6 xl:col-span-4'
        >
          <div className='space-y-1.5'>
            <Skeleton className='h-5 w-36 rounded-md bg-[var(--bg-surface-muted)]' />
            <Skeleton className='h-3.5 w-52 rounded bg-[var(--bg-surface-subtle)]' />
          </div>
          <div className='my-2 flex items-center justify-center'>
            <Skeleton className='size-[176px] rounded-full bg-[var(--bg-surface-subtle)]' />
          </div>
          <div className='space-y-2.5 border-t border-[var(--border-subtle)] pt-3'>
            <Skeleton className='h-9 w-full rounded-lg bg-[var(--bg-surface-subtle)]' />
            <Skeleton className='h-9 w-full rounded-lg bg-[var(--bg-surface-subtle)]' />
          </div>
        </div>
      </section>

      <div className='token-card space-y-3 p-6'>
        <Skeleton className='h-5 w-48 rounded-md bg-[var(--bg-surface-muted)]' />
        <Skeleton className='h-10 w-full rounded-lg bg-[var(--bg-surface-subtle)]' />
        <Skeleton className='h-10 w-full rounded-lg bg-[var(--bg-surface-subtle)]' />
      </div>
    </div>
  )
}

export function OverviewPage() {
  const { registry } = useCurrencies()
  const [activeDays, setActiveDays] = useState<number | null>(30)
  const [from, setFrom] = useState(() => isoDateDaysAgo(30))
  const [to, setTo] = useState(() => isoDateDaysAgo(0))
  const [validRange, setValidRange] = useState(() => ({
    from: isoDateDaysAgo(30),
    to: isoDateDaysAgo(0),
  }))

  const isDateRangeInvalid = Boolean(from && to && from > to)

  const overviewQuery = useQuery({
    queryKey: ['admin-overview', validRange.from, validRange.to],
    queryFn: () =>
      opsApi.getOverview({ from: validRange.from, to: validRange.to }),
  })

  const timeseriesQuery = useQuery({
    queryKey: [
      'admin-analytics-timeseries',
      validRange.from,
      validRange.to,
      'day',
    ],
    queryFn: () =>
      opsApi.getAnalyticsTimeseries({
        from: validRange.from,
        to: validRange.to,
        group_by: 'day',
      }),
    retry: false,
  })

  const statusQuery = useQuery({
    queryKey: ['quickstart-status'],
    queryFn: () => quickstartApi.getStatus(),
    retry: false,
  })

  function updateDateRange(nextFrom: string, nextTo: string) {
    setActiveDays(null)
    setFrom(nextFrom)
    setTo(nextTo)
    if (nextFrom && nextTo && nextFrom <= nextTo) {
      setValidRange({ from: nextFrom, to: nextTo })
    }
  }

  function applyWindow(days: number) {
    const nextFrom = isoDateDaysAgo(days)
    const nextTo = isoDateDaysAgo(0)
    setActiveDays(days)
    setFrom(nextFrom)
    setTo(nextTo)
    setValidRange({ from: nextFrom, to: nextTo })
  }

  const sparklines = useMemo(() => {
    const points = timeseriesQuery.data?.timeseries ?? []
    const currency =
      timeseriesQuery.data?.reporting_base_currency ??
      overviewQuery.data?.reporting_summary?.currency ??
      overviewQuery.data?.reporting_base_currency ??
      'USD'
    return {
      revenue: points.map((p) =>
        Number(
          atomsToDecimal(p.net_revenue_reporting_atoms, currency, { registry })
        )
      ),
      cost: points.map((p) =>
        Number(
          atomsToDecimal(p.supplier_cost_reporting_atoms, currency, {
            registry,
          })
        )
      ),
      margin: points.map((p) =>
        Number(
          atomsToDecimal(p.gross_margin_reporting_atoms, currency, { registry })
        )
      ),
      requests: points.map((p) => Number(p.request_count)),
    }
  }, [timeseriesQuery.data, overviewQuery.data, registry])

  return (
    <PageLayout
      title='经营概览与数据分析'
      description='统一基准币种折算营收、毛利趋势、多币种构成与平台供给健康实时洞察。'
      actions={
        <div className='flex w-full max-w-full min-w-0 flex-wrap items-center gap-2.5 sm:w-auto'>
          <div
            className={cn(
              'flex min-h-9 w-full max-w-full flex-wrap items-center gap-1.5 rounded-lg border bg-[var(--bg-surface)] px-2.5 py-1 sm:w-auto sm:flex-nowrap sm:py-0',
              isDateRangeInvalid
                ? 'border-[var(--status-danger-border)]'
                : 'border-[var(--border-subtle)]'
            )}
          >
            <Calendar className='size-3.5 shrink-0 text-[var(--text-muted)]' />
            <Input
              id='ov-from'
              aria-label='开始日期'
              aria-invalid={isDateRangeInvalid}
              type='date'
              max={to || undefined}
              value={from}
              onChange={(event) => updateDateRange(event.target.value, to)}
              className='font-mono-tabular h-7 min-w-0 flex-1 border-0 bg-transparent px-1 text-[12px] shadow-none focus-visible:ring-0 sm:w-[124px] sm:flex-none'
            />
            <span className='shrink-0 text-[12px] text-[var(--text-muted)]'>
              至
            </span>
            <Input
              id='ov-to'
              aria-label='结束日期'
              aria-invalid={isDateRangeInvalid}
              type='date'
              min={from || undefined}
              value={to}
              onChange={(event) => updateDateRange(from, event.target.value)}
              className='font-mono-tabular h-7 min-w-0 flex-1 border-0 bg-transparent px-1 text-[12px] shadow-none focus-visible:ring-0 sm:w-[124px] sm:flex-none'
            />
          </div>

          <div
            role='group'
            aria-label='时间窗口快捷切换'
            className='flex h-9 max-w-full items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
          >
            {[7, 30, 90].map((days) => (
              <button
                key={days}
                type='button'
                onClick={() => applyWindow(days)}
                className={cn(
                  'h-full rounded-md px-2.5 text-[12.5px] whitespace-nowrap transition-colors',
                  activeDays === days
                    ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-semibold text-[var(--brand-text)] shadow-xs'
                    : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                近 {days} 天
              </button>
            ))}
          </div>
        </div>
      }
    >
      {isDateRangeInvalid && (
        <Alert variant='destructive'>
          <AlertTriangle className='size-4' />
          <AlertTitle>日期区间无效</AlertTitle>
          <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
            <span>
              开始日期（{from}）不能晚于结束日期（{to}
              ），当前仍展示最近有效区间（{validRange.from} 至 {validRange.to}
              ）的数据。
            </span>
            <div className='flex flex-wrap items-center gap-2'>
              <Button
                type='button'
                size='sm'
                variant='outline'
                onClick={() => updateDateRange(to, from)}
              >
                互换起止日期
              </Button>
              <Button
                type='button'
                size='sm'
                variant='outline'
                onClick={() => applyWindow(30)}
              >
                恢复近 30 天
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}

      {statusQuery.data && !statusQuery.data.initialized && (
        <Alert variant='info'>
          <Rocket className='size-4' />
          <AlertTitle>尚需完成初始渠道与模型配置</AlertTitle>
          <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
            <span>
              当前尚未同时配置启用中的渠道和模型，请使用 60 秒向导快速开通。
            </span>
            <Button size='sm' asChild>
              <Link to='/quickstart'>启动 60 秒快速向导</Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <QueryContent query={overviewQuery} fallback={<OverviewSkeleton />}>
        {(data) => {
          const currencyEntries = Object.entries(data.revenue_by_currency)
          let rollupRequests = 0n
          let rollupErrors = 0n
          for (const [, summary] of currencyEntries) {
            rollupRequests += BigInt(summary.request_count)
            rollupErrors += BigInt(summary.error_count)
          }
          const totalRequests = data.request_summary
            ? BigInt(data.request_summary.settled_requests)
            : rollupRequests
          const totalErrors = data.request_summary
            ? BigInt(data.request_summary.charge_errors)
            : rollupErrors
          const gatewayRejected = BigInt(
            data.request_summary?.gateway_rejected ??
              data.gateway_rejected_count ??
              timeseriesQuery.data?.totals?.gateway_rejected_count ??
              '0'
          )

          const reportingCurrency =
            data.reporting_summary?.currency ??
            data.reporting_base_currency ??
            'USD'
          const reportingNetRevenue =
            data.reporting_summary?.net_customer_revenue_atoms ??
            data.usd_summary.net_customer_revenue_usd_atoms
          const reportingSupplierCost =
            data.reporting_summary?.supplier_cost_atoms ??
            data.usd_summary.supplier_cost_usd_atoms
          const reportingGrossMargin =
            data.reporting_summary?.gross_margin_atoms ??
            data.usd_summary.gross_margin_usd_atoms
          const reportingSubsidy =
            data.reporting_summary?.subsidy_atoms ??
            data.usd_summary.subsidy_usd_atoms ??
            '0'
          const unconverted =
            data.reporting_summary?.unconverted_currencies ?? []

          const marginPct = computeMarginPercent(
            reportingNetRevenue,
            reportingGrossMargin
          )
          const costRatioPct = computeRatioPercent(
            reportingSupplierCost,
            reportingNetRevenue
          )
          const availabilityPct =
            totalRequests > 0n
              ? (
                  ((Number(totalRequests) - Number(totalErrors)) /
                    Number(totalRequests)) *
                  100
                ).toFixed(2)
              : null
          const errorPct =
            totalRequests > 0n
              ? ((Number(totalErrors) / Number(totalRequests)) * 100).toFixed(2)
              : '0.00'

          return (
            <div className='space-y-6'>
              <OverviewActionItems unconvertedCurrencies={unconverted} />

              <section className='grid gap-5 sm:grid-cols-2 xl:grid-cols-4'>
                <StatCard
                  label={`折算净营收 (${reportingCurrency})`}
                  value={
                    <Amount
                      atoms={reportingNetRevenue}
                      currency={reportingCurrency}
                      registry={registry}
                      className='font-kpi-tabular'
                    />
                  }
                  badge={reportingCurrency}
                  badgeTone='brand'
                  hint={`积分锚定 ${data.usd_summary.points_per_usd} pts/$1`}
                  sparkline={sparklines.revenue}
                  sparklineTone='brand'
                />

                <StatCard
                  label={`上游供应商成本 (${reportingCurrency})`}
                  value={
                    <Amount
                      atoms={reportingSupplierCost}
                      currency={reportingCurrency}
                      registry={registry}
                      className='font-kpi-tabular'
                    />
                  }
                  badge={costRatioPct ? `占比 ${costRatioPct}` : undefined}
                  badgeTone='neutral'
                  hint={
                    reportingCurrency !== 'USD'
                      ? `原生 USD：${formatCurrencyAtoms(data.usd_summary.supplier_cost_usd_atoms, 'USD', { registry })}`
                      : `统计区间 ${data.from} 至 ${data.to}`
                  }
                  sparkline={sparklines.cost}
                  sparklineTone='neutral'
                />

                <StatCard
                  label={`综合毛利 (${reportingCurrency})`}
                  value={
                    <Amount
                      atoms={reportingGrossMargin}
                      currency={reportingCurrency}
                      registry={registry}
                      showSign
                      className='font-kpi-tabular'
                    />
                  }
                  badge={marginPct ? `毛利率 ${marginPct}` : undefined}
                  badgeTone={
                    BigInt(reportingGrossMargin) < 0n ? 'danger' : 'success'
                  }
                  hint={
                    BigInt(reportingSubsidy) > 0n
                      ? `含平台补贴 ${formatCurrencyAtoms(reportingSubsidy, reportingCurrency, { registry })}`
                      : '折算净营收 − 上游成本'
                  }
                  sparkline={sparklines.margin}
                  sparklineTone='success'
                />

                <StatCard
                  label='上游推理可用性'
                  value={totalRequests.toLocaleString()}
                  badge={availabilityPct ? `${availabilityPct}%` : '待采样'}
                  badgeTone={
                    availabilityPct && Number(availabilityPct) < 98
                      ? 'warning'
                      : 'success'
                  }
                  hint={
                    <div className='flex flex-wrap items-center gap-x-1.5 gap-y-1'>
                      <span>
                        结算错误{' '}
                        <span className='font-mono-tabular font-medium text-[var(--text-secondary)]'>
                          {totalErrors.toLocaleString()} ({errorPct}%)
                        </span>
                      </span>
                      {gatewayRejected > 0n && (
                        <>
                          <span aria-hidden='true'>·</span>
                          <Link
                            to='/request-logs'
                            className='font-mono-tabular inline-flex items-center rounded-full border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-1.5 py-0.25 text-[11px] font-semibold whitespace-nowrap text-[var(--status-warning)] hover:opacity-85'
                          >
                            网关拦截 {gatewayRejected.toLocaleString()}
                          </Link>
                        </>
                      )}
                    </div>
                  }
                  sparkline={sparklines.requests}
                  sparklineTone='info'
                />
              </section>

              <section className='grid grid-cols-12 items-stretch gap-5'>
                <div className='col-span-12 xl:col-span-8'>
                  <OverviewComboChart
                    timeseries={timeseriesQuery.data?.timeseries ?? []}
                    reportingCurrency={reportingCurrency}
                    registry={registry}
                  />
                </div>
                <div className='col-span-12 xl:col-span-4'>
                  <OverviewCurrencyDonut
                    revenueByCurrency={data.revenue_by_currency}
                    reportingCurrency={reportingCurrency}
                    reportingTotalAtoms={reportingNetRevenue}
                    registry={registry}
                  />
                </div>
              </section>

              <OverviewAnalyticsPanel
                from={validRange.from}
                to={validRange.to}
                overview={data}
              />
            </div>
          )
        }}
      </QueryContent>
    </PageLayout>
  )
}
