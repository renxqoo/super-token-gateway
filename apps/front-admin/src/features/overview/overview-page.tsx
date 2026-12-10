import { useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import { financeApi, parityApi } from '@/api'
import { AlertCircle, CheckCircle2, Clock } from 'lucide-react'
import { formatDateTime } from '@/lib/datetime'
import { billingUnitLabel } from '@/lib/money'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { FilterBar, type FilterField } from '@/components/resource-table'
import { BillingUnitFilter } from '@/features/shared/currency-select'
import { BillingAccountFilter } from '@/features/shared/entity-filter'
import { useChannels } from '@/features/shared/entity-options'
import { CashflowAnalytics } from './cashflow-analytics'
import { DimensionAnalytics } from './dimension-analytics'
import { KpiHeroStrip } from './kpi-hero-strip'
import { buildTimeseriesQueryParams } from './overview-metrics'
import { PlatformHealthPanel } from './platform-health-panel'
import {
  activeRange,
  summaryRanges,
  toSummaryQuery,
  type SummaryRange,
} from './summary'
import { OverviewTimeseries } from './timeseries-chart'
import { TokenMixCard } from './token-mix-card'

const route = getRouteApi('/_authenticated/')

const rangeLabels: Record<SummaryRange, string> = {
  '24h': '近 24 小时',
  '7d': '近 7 天',
  '30d': '近 30 天',
  all: '全部',
}

const filters: FilterField[] = [
  { key: 'from', label: '开始时间', type: 'datetime' },
  { key: 'to', label: '结束时间', type: 'datetime' },
  {
    key: 'billing_account_id',
    label: '计费账户',
    control: BillingAccountFilter,
  },
  { key: 'currency', label: '计费单位', control: BillingUnitFilter },
]

function ActionItemsBar() {
  const query = useQuery({
    queryKey: ['overview-action-items'],
    queryFn: parityApi.getOverviewActionItems,
    refetchInterval: 30_000,
    retry: false,
  })
  const data = query.data
  if (!data) return null
  const items = [
    {
      label: '待审批企业',
      count: data.pending_enterprise_apps,
      to: '/organizations' as const,
      search: { tab: 'applications' },
    },
    {
      label: '异常积分订单',
      count: data.point_orders_attention,
      to: '/finance/points' as const,
      search: { state: 'ATTENTION' },
    },
    {
      label: '待对账请求',
      count: data.reconciliation_pending ?? 0,
      to: '/finance/reconciliation' as const,
      search: { filter: 'unknown' },
    },
    {
      label: '超预扣待复核',
      count: data.supplier_overruns_pending ?? 0,
      to: '/finance/reconciliation' as const,
      search: { filter: 'overrun' },
    },
    {
      label: '凭证待复核',
      count: data.receipt_reviews_pending ?? 0,
      to: '/finance/reconciliation' as const,
      search: { filter: 'review' },
    },
    {
      label: '配置同步异常',
      count: data.sync_failures + data.sync_pending,
      to: '/ops/health' as const,
      search: { tab: 'sync' },
    },
  ]
  const totalAttention = items.reduce((sum, item) => sum + item.count, 0)

  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 transition-colors',
        totalAttention > 0
          ? 'border-amber-500/35 bg-amber-500/[0.04]'
          : 'bg-card'
      )}
    >
      <div className='flex flex-wrap items-center gap-2'>
        <span className='inline-flex items-center gap-1.5 text-sm font-medium'>
          {totalAttention > 0 ? (
            <AlertCircle className='size-4 text-amber-500' />
          ) : (
            <CheckCircle2 className='size-4 text-emerald-500' />
          )}
          <span>待办与风险提醒</span>
        </span>
        {items.map((item) => (
          <Link
            key={item.label}
            to={item.to}
            search={item.search}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors',
              item.count > 0
                ? 'border-destructive/30 bg-destructive/[0.06] font-medium text-foreground hover:bg-destructive/15'
                : 'border-border/70 bg-background/70 text-muted-foreground hover:bg-accent hover:text-foreground'
            )}
          >
            <span>{item.label}</span>
            <Badge
              variant={item.count > 0 ? 'destructive' : 'secondary'}
              className='rounded-full px-1.5 py-0 font-mono text-[11px] tabular-nums'
            >
              {item.count}
            </Badge>
          </Link>
        ))}
      </div>
      {data.usage_projection_latest_at && (
        <span className='inline-flex items-center gap-1 text-xs text-muted-foreground'>
          <Clock className='size-3' />
          用量趋势最近同步：{formatDateTime(data.usage_projection_latest_at)}
        </span>
      )}
    </div>
  )
}

export function OverviewPage() {
  const search = route.useSearch()
  const navigate = route.useNavigate()
  const channels = useChannels()
  const range = activeRange(search)
  const [selectedCurrencyState, setSelectedCurrencyState] = useState<{
    scope: string
    value: string
  } | null>(null)
  const [granularityOverride, setGranularityOverride] = useState<{
    scope: string
    value: 'hour' | 'day'
  } | null>(null)

  const currencyScope = search.currency ?? ''
  const selectedCurrency =
    selectedCurrencyState?.scope === currencyScope
      ? selectedCurrencyState.value
      : null

  const rangeScope = `${range ?? 'custom'}:${search.from ?? ''}:${search.to ?? ''}`
  const defaultGranularity: 'hour' | 'day' = range === '24h' ? 'hour' : 'day'
  const granularity: 'hour' | 'day' =
    granularityOverride?.scope === rangeScope
      ? granularityOverride.value
      : defaultGranularity

  const summaryParams = useMemo(
    () => toSummaryQuery(search, new Date()),
    [search]
  )

  const summaryQuery = useQuery({
    queryKey: ['summary', summaryParams],
    queryFn: () => financeApi.getSummary(summaryParams),
    placeholderData: keepPreviousData,
  })

  const timeseriesParams = useMemo(
    () =>
      buildTimeseriesQueryParams({
        granularity,
        currency: search.currency,
        billingAccountId: search.billing_account_id,
        from: summaryParams.from,
        to: summaryParams.to,
      }),
    [
      granularity,
      search.currency,
      search.billing_account_id,
      summaryParams.from,
      summaryParams.to,
    ]
  )

  const timeseriesQuery = useQuery({
    queryKey: ['analytics-timeseries', timeseriesParams],
    queryFn: () => parityApi.getAnalyticsTimeseries(timeseriesParams),
  })

  const channelLabelOf = useMemo(() => {
    const options = [
      ...channels.options,
      { value: 'unknown', label: '未知渠道' },
    ]
    return (key: string) =>
      options.find(({ value }) => value === key)?.label ?? key
  }, [channels.options])

  const currencies = useMemo(
    () => summaryQuery.data?.by_currency ?? [],
    [summaryQuery.data]
  )
  const activeCurrencySummary = useMemo(() => {
    if (currencies.length === 0) return null
    if (selectedCurrency) {
      const matched = currencies.find(
        (item) => item.currency === selectedCurrency
      )
      if (matched) return matched
    }
    return currencies[0] ?? null
  }, [currencies, selectedCurrency])

  const timeseriesItems = timeseriesQuery.data?.items ?? []
  const multiCurrencyFilter =
    currencies.length > 1 && !search.currency && activeCurrencySummary
      ? activeCurrencySummary.currency
      : undefined

  return (
    <PageLayout
      title='经营概览'
      description='按客户币种实时洞察平台营收、上游成本、毛利结构、Token 效率与渠道健康态势。'
      actions={
        <div
          className='inline-flex flex-wrap items-center rounded-lg bg-muted p-0.5'
          role='group'
          aria-label='时间范围'
        >
          {summaryRanges.map((option) => (
            <Button
              key={option}
              size='sm'
              variant={range === option ? 'secondary' : 'ghost'}
              aria-pressed={range === option}
              className={cn(
                'h-7 rounded-md px-3 text-xs',
                range === option && 'bg-background shadow-xs'
              )}
              onClick={() =>
                void navigate({
                  search: (previous) => ({
                    ...previous,
                    range: option,
                    from: undefined,
                    to: undefined,
                  }),
                })
              }
            >
              {rangeLabels[option]}
            </Button>
          ))}
        </div>
      }
    >
      <div className='space-y-3'>
        <div className='rounded-xl border bg-muted/20 px-4 py-2.5'>
          <FilterBar
            fields={filters.map((field) =>
              field.key === 'currency'
                ? {
                    ...field,
                    knownValues: currencies.map((item) => item.currency),
                  }
                : field
            )}
            value={search}
            onApply={(patch) =>
              void navigate({
                search: (previous) => ({ ...previous, ...patch }),
              })
            }
          />
        </div>

        <ActionItemsBar />
      </div>

      <QueryContent query={summaryQuery}>
        {(summary) => (
          <div
            className={cn(
              'space-y-6',
              summaryQuery.isPlaceholderData && 'opacity-60'
            )}
          >
            {summary.by_currency.length > 1 && (
              <div
                className='flex flex-wrap items-center gap-2'
                role='tablist'
                aria-label='按计费单位切换经营视角'
              >
                {summary.by_currency.map((item) => {
                  const isActive =
                    activeCurrencySummary?.currency === item.currency
                  return (
                    <button
                      key={item.currency}
                      type='button'
                      role='tab'
                      aria-selected={isActive}
                      onClick={() =>
                        setSelectedCurrencyState({
                          scope: currencyScope,
                          value: item.currency,
                        })
                      }
                      className={cn(
                        'inline-flex items-center gap-2.5 rounded-xl border px-3.5 py-2 text-left transition-all',
                        isActive
                          ? 'border-chart-1 bg-chart-1/[0.07] shadow-xs ring-1 ring-chart-1/20'
                          : 'bg-card hover:border-foreground/25 hover:bg-accent/40'
                      )}
                    >
                      <Badge
                        variant={isActive ? 'default' : 'secondary'}
                        className='font-mono text-[11px]'
                      >
                        {billingUnitLabel(item.currency)}
                      </Badge>
                      <Amount
                        atoms={item.net_customer_revenue_atoms}
                        compact
                        className='font-mono text-sm font-semibold'
                      />
                      <span className='text-xs text-muted-foreground tabular-nums'>
                        {item.charge_count.toLocaleString('zh-CN')} 笔
                      </span>
                    </button>
                  )
                })}
              </div>
            )}

            {activeCurrencySummary ? (
              <KpiHeroStrip
                summary={activeCurrencySummary}
                timeseriesItems={timeseriesItems}
              />
            ) : (
              <div className='rounded-xl border border-dashed bg-card/50 px-6 py-8 text-center text-sm text-muted-foreground'>
                所选范围内没有账务数据。
              </div>
            )}
          </div>
        )}
      </QueryContent>

      <div className='grid items-stretch gap-4 xl:grid-cols-12'>
        <div className='xl:col-span-8'>
          <OverviewTimeseries
            currency={search.currency}
            billingAccountId={search.billing_account_id}
            from={summaryParams.from}
            to={summaryParams.to}
            granularity={granularity}
            onGranularityChange={(next) =>
              setGranularityOverride({ scope: rangeScope, value: next })
            }
            externalQuery={timeseriesQuery}
            currencyFilter={multiCurrencyFilter}
          />
        </div>
        <div className='xl:col-span-4'>
          <TokenMixCard
            query={timeseriesQuery}
            currencyFilter={multiCurrencyFilter}
          />
        </div>
      </div>

      {summaryQuery.data && activeCurrencySummary && (
        <div
          className={cn(
            'space-y-6',
            summaryQuery.isPlaceholderData && 'opacity-60'
          )}
        >
          <CashflowAnalytics summary={activeCurrencySummary} />
          <DimensionAnalytics
            currency={activeCurrencySummary.currency}
            byModel={summaryQuery.data.by_model}
            byBillingAccount={summaryQuery.data.by_billing_account}
            byChannel={summaryQuery.data.by_channel}
            channelLabelOf={channelLabelOf}
            from={summaryParams.from}
            to={summaryParams.to}
          />
        </div>
      )}

      <PlatformHealthPanel />
    </PageLayout>
  )
}
