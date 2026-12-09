import { useMemo } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import { enterpriseApi, financeApi, parityApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import { type SummaryCurrency } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { billingUnitLabel } from '@/lib/money'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { DetailList } from '@/components/display/detail-list'
import { StatCard } from '@/components/display/stat-card'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { FilterBar, type FilterField } from '@/components/resource-table'
import { BillingUnitFilter } from '@/features/shared/currency-select'
import { BillingAccountFilter } from '@/features/shared/entity-filter'
import { useChannels } from '@/features/shared/entity-options'
import { RevenueBreakdown } from './revenue-breakdown'
import {
  activeRange,
  summaryRanges,
  toSummaryQuery,
  type SummaryRange,
} from './summary'
import { OverviewTimeseries } from './timeseries-chart'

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
      search: undefined,
    },
    {
      label: '超预扣待复核',
      count: data.supplier_overruns_pending ?? 0,
      to: '/finance/reconciliation' as const,
      search: undefined,
    },
    {
      label: '配置同步异常',
      count: data.sync_failures + data.sync_pending,
      to: '/ops/health' as const,
      search: { tab: 'sync' },
    },
  ]
  return (
    <div className='flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3'>
      <div className='flex flex-wrap items-center gap-2'>
        <span className='text-sm font-medium'>待办与风险提醒</span>
        {items.map((item) => (
          <Link
            key={item.label}
            to={item.to}
            search={item.search}
            className='inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors hover:bg-accent'
          >
            <span>{item.label}</span>
            <Badge
              variant={item.count > 0 ? 'destructive' : 'secondary'}
              className='px-1.5 py-0 text-[11px] tabular-nums'
            >
              {item.count}
            </Badge>
          </Link>
        ))}
      </div>
      {data.usage_projection_latest_at && (
        <span className='text-xs text-muted-foreground'>
          用量趋势最近同步：{formatDateTime(data.usage_projection_latest_at)}
        </span>
      )}
    </div>
  )
}

function SystemStatus() {
  const gatewayHealth = useQuery({
    queryKey: ['gateway-health'],
    queryFn: parityApi.getGatewayHealth,
    refetchInterval: 30_000,
  })
  const health = useQuery({
    queryKey: ['channel-health-summary', '1h'],
    queryFn: () => parityApi.getChannelHealthSummary({ window: '1h' }),
    refetchInterval: 30_000,
  })
  const sync = useQuery({
    queryKey: ['organization-sync'],
    queryFn: enterpriseApi.getOrganizationSync,
  })
  return (
    <div className='grid gap-4 sm:grid-cols-3'>
      <QueryContent query={gatewayHealth}>
        {(gw) => (
          <StatCard
            label='网关运行状态'
            value={gw.ok === false ? '异常' : '正常'}
            hint={`配置纪元 #${gw.config_epoch ?? gw.epoch ?? '—'} · Redis ${gw.redis_connected === false ? '未连接' : '正常'}`}
          />
        )}
      </QueryContent>
      <QueryContent query={health}>
        {(summary) => {
          const counts = summary.summary_counts
          const unhealthy =
            counts.open +
            counts.cooldown +
            counts.slow_start +
            counts.degraded +
            counts.drained +
            counts.deweighted
          const breakdown = [
            counts.open > 0 ? `熔断 ${counts.open}` : '',
            counts.cooldown > 0 ? `冷却 ${counts.cooldown}` : '',
            counts.slow_start > 0 ? `慢启动 ${counts.slow_start}` : '',
            counts.degraded > 0 ? `降级 ${counts.degraded}` : '',
            counts.drained > 0 ? `排空 ${counts.drained}` : '',
            counts.deweighted > 0 ? `降权 ${counts.deweighted}` : '',
          ].filter(Boolean)
          const totalChannels =
            summary.total_channels ?? summary.channels.length
          return (
            <StatCard
              label='未正常运行的渠道'
              value={unhealthy}
              hint={
                <Link to='/ops/health' className='underline underline-offset-4'>
                  {breakdown.length > 0 ? `${breakdown.join(' · ')} · ` : ''}
                  {`共 ${totalChannels} 个渠道，查看详情`}
                </Link>
              }
            />
          )
        }}
      </QueryContent>
      <QueryContent query={sync}>
        {({ pending }) => (
          <StatCard
            label='待同步到网关的组织'
            value={pending}
            hint={
              <Link
                to='/ops/health'
                search={{ tab: 'sync' } as never}
                className='underline underline-offset-4'
              >
                查看同步状态
              </Link>
            }
          />
        )}
      </QueryContent>
    </div>
  )
}

function CurrencySummary({ summary }: { summary: SummaryCurrency }) {
  const { currency } = summary
  const isPoints = currency === SERVICE_POINTS
  const amountOf = (atoms: string | null) => (
    <Amount
      atoms={atoms}
      currency={currency}
      compact
      className='whitespace-normal'
    />
  )
  return (
    <>
      <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
        <StatCard
          label='净收入'
          value={amountOf(summary.net_customer_revenue_atoms)}
        />
        <StatCard
          label='上游成本'
          value={
            summary.supplier_cost_atoms === null
              ? '待折算'
              : amountOf(summary.supplier_cost_atoms)
          }
          hint={
            summary.unconverted_supplier_currencies?.length
              ? `缺少汇率（${summary.unconverted_supplier_currencies.join('、')}）`
              : undefined
          }
        />
        <StatCard
          label='毛利'
          value={
            summary.gross_margin_atoms === null
              ? '待折算'
              : amountOf(summary.gross_margin_atoms)
          }
        />
        <StatCard
          label='费用笔数'
          value={summary.charge_count}
          hint={`其中平台承担审核费用 ${summary.moderation_absorbed_count} 笔`}
        />
      </div>
      <SectionCard title='资金汇总'>
        <DetailList
          className='xl:grid-cols-4'
          items={[
            {
              label: '客户账单',
              value: amountOf(summary.customer_billed_atoms),
            },
            {
              label: '客户退款',
              value: amountOf(summary.customer_refunded_atoms),
            },
            {
              label: '客户已支付',
              value: amountOf(summary.customer_funded_atoms),
            },
            { label: '客户欠款', value: amountOf(summary.customer_debt_atoms) },
            {
              label: isPoints ? '付费积分入账' : '现金充值',
              value: amountOf(summary.cash_topup_atoms),
            },
            {
              label: isPoints ? '发放赠送积分' : '发放赠金',
              value: amountOf(summary.grant_issued_atoms),
            },
            {
              label: isPoints ? '积分调账净额' : '客户调账净额',
              value: amountOf(summary.customer_adjustment_net_atoms),
            },
            {
              label: '上游充值',
              value: amountOf(summary.supplier_recharge_atoms),
            },
            {
              label: '上游调账净额',
              value: amountOf(summary.supplier_adjustment_net_atoms),
            },
          ]}
        />
      </SectionCard>
    </>
  )
}

export function OverviewPage() {
  const search = route.useSearch()
  const navigate = route.useNavigate()
  const channels = useChannels()
  const range = activeRange(search)
  const summaryParams = useMemo(
    () => toSummaryQuery(search, new Date()),
    [search]
  )
  const query = useQuery({
    queryKey: ['summary', summaryParams],
    queryFn: () => financeApi.getSummary(summaryParams),
    placeholderData: keepPreviousData,
  })
  const labelFrom =
    (options: { value: string; label: string }[]) => (key: string) =>
      options.find(({ value }) => value === key)?.label ?? key

  return (
    <PageLayout
      title='经营概览'
      description='按客户币种分别统计收入、成本和毛利。上游成本按定价时的汇率折算。'
    >
      <div className='flex flex-wrap items-end gap-3'>
        <div
          className='flex flex-wrap gap-2'
          role='group'
          aria-label='时间范围'
        >
          {summaryRanges.map((option) => (
            <Button
              key={option}
              size='sm'
              variant={range === option ? 'secondary' : 'outline'}
              aria-pressed={range === option}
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
        <FilterBar
          fields={filters.map((field) =>
            field.key === 'currency'
              ? {
                  ...field,
                  knownValues: query.data?.by_currency.map(
                    (item) => item.currency
                  ),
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
      <SystemStatus />
      <OverviewTimeseries
        currency={search.currency}
        billingAccountId={search.billing_account_id}
        from={summaryParams.from}
        to={summaryParams.to}
      />
      <QueryContent query={query}>
        {(summary) => (
          <div
            className={cn('space-y-8', query.isPlaceholderData && 'opacity-60')}
          >
            {summary.by_currency.length === 0 && (
              <p className='text-sm text-muted-foreground'>
                所选范围内没有账务数据。
              </p>
            )}
            {summary.by_currency.map((item) => (
              <section key={item.currency} className='space-y-4'>
                <h2 className='text-lg font-semibold'>
                  {billingUnitLabel(item.currency)}
                </h2>
                <CurrencySummary summary={item} />
                <div className='grid items-start gap-4 xl:grid-cols-3'>
                  <RevenueBreakdown
                    title='模型'
                    rows={summary.by_model}
                    currency={item.currency}
                    labelOf={(key) => key}
                  />
                  <RevenueBreakdown
                    title='计费账户'
                    rows={summary.by_billing_account}
                    currency={item.currency}
                    labelOf={(key) => {
                      const matched = summary.by_billing_account.find(
                        (row) =>
                          row.key === key && row.currency === item.currency
                      )
                      if (matched?.billing_account_name) {
                        return `${matched.billing_account_name}（${matched.currency}）`
                      }
                      return key
                    }}
                  />
                  <RevenueBreakdown
                    title='渠道'
                    rows={summary.by_channel}
                    currency={item.currency}
                    labelOf={labelFrom([
                      ...channels.options,
                      { value: 'unknown', label: '未知渠道' },
                    ])}
                  />
                </div>
              </section>
            ))}
          </div>
        )}
      </QueryContent>
    </PageLayout>
  )
}
