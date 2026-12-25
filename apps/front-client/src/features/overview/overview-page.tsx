import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { billingApi, marketplaceApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { StatCard } from '@gateway/console-ui/display/stat-card'
import { currencyBadgeLabel } from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  ArrowRight,
  CreditCard,
  KeyRound,
  Sparkles,
  Terminal,
} from 'lucide-react'
import { type UsageDailyRollup } from '@/api/billing'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { UsageChart } from '@/components/display/usage-chart'
import { PageLayout } from '@/components/page/page-layout'
import {
  buildChartPoints,
  formatUsageCount,
} from '@/features/usage/usage-aggregations'
import { OverviewBalanceCards } from './overview-balance-cards'

function isoDaysAgo(days: number) {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
}

function buildTopModels(items: UsageDailyRollup[]) {
  const map = new Map<
    string,
    { model_id: string; requests: bigint; cost: bigint }
  >()
  for (const row of items) {
    const cur = map.get(row.model_id) ?? {
      model_id: row.model_id,
      requests: 0n,
      cost: 0n,
    }
    cur.requests += BigInt(row.request_count)
    cur.cost += BigInt(row.customer_cost_atoms) - BigInt(row.refunded_atoms)
    map.set(row.model_id, cur)
  }
  return [...map.values()]
    .sort((a, b) => (b.cost > a.cost ? 1 : b.cost < a.cost ? -1 : 0))
    .slice(0, 6)
}

export function OverviewPage() {
  const workspace = useWorkspace()
  const { byCode } = useCurrencies()
  const orgId = workspace.orgId
  const from30d = useMemo(() => isoDaysAgo(30), [])
  const toToday = useMemo(() => isoDaysAgo(0), [])

  const walletQuery = useQuery({
    queryKey: ['client-wallet', orgId],
    queryFn: () => billingApi.getWallet(orgId!),
    enabled: Boolean(orgId) && !workspace.isTeamMember,
  })
  const summaryQuery = useQuery({
    queryKey: ['client-usage-summary', orgId, from30d, toToday],
    queryFn: () =>
      billingApi.getUsageSummary(orgId!, { from: from30d, to: toToday }),
    enabled: Boolean(orgId),
  })
  const modelsQuery = useQuery({
    queryKey: ['client-models', workspace.currency],
    queryFn: () => marketplaceApi.listModels({ currency: workspace.currency }),
  })

  const modelNameById = useMemo(
    () =>
      new Map(
        (modelsQuery.data?.items ?? []).map((item) => [
          item.id,
          item.display_name || item.public_id,
        ])
      ),
    [modelsQuery.data]
  )

  return (
    <PageLayout
      title='开发者概览'
      description={
        workspace.org ? (
          <span className='inline-flex flex-wrap items-center gap-2'>
            <span>
              {workspace.isPersonal
                ? `当前个人空间：${workspace.org.name}`
                : `当前组织：${workspace.org.name}`}
            </span>
            <Badge variant='outline' className='font-mono text-xs'>
              {currencyBadgeLabel(workspace.org.settlement_currency, byCode)}
            </Badge>
          </span>
        ) : (
          '统一多协议模型网关控制台，快速查看钱包余额、赠金、订阅额度与消费趋势。'
        )
      }
      actions={
        <div className='flex flex-wrap gap-2'>
          <Button variant='outline' asChild>
            <Link to='/models'>
              <Sparkles /> 浏览模型
            </Link>
          </Button>
          <Button variant='outline' asChild>
            <Link to='/keys'>
              <KeyRound /> 管理 API Keys
            </Link>
          </Button>
          {!workspace.isTeamMember && (
            <Button variant='outline' asChild>
              <Link to='/billing' search={{ tab: 'topup' }}>
                <CreditCard /> 充值与账单
              </Link>
            </Button>
          )}
          <Button asChild>
            <Link to='/playground'>
              <Terminal /> 打开 Playground
            </Link>
          </Button>
        </div>
      }
    >
      <OverviewBalanceCards
        isTeamMember={workspace.isTeamMember}
        isPersonal={workspace.isPersonal}
        myAllocation={workspace.org?.my_allocation}
        walletQuery={walletQuery}
        enterpriseQuotaOrgs={workspace.enterpriseQuotaOrgs}
        onSelectOrg={workspace.setOrg}
      />

      <QueryContent query={summaryQuery}>
        {(summary) => {
          const chartPoints = buildChartPoints(
            summary.items,
            workspace.currency,
            byCode
          )
          const topModels = buildTopModels(summary.items)
          const totalTokens =
            BigInt(summary.totals.input_tokens) +
            BigInt(summary.totals.output_tokens)
          const gatewayRejected = BigInt(
            summary.totals.gateway_rejected_count ?? '0'
          )
          const billedErrors = BigInt(summary.totals.error_count)
          return (
            <>
              <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
                <StatCard
                  label='近 30 天净消费'
                  value={
                    <Amount
                      atoms={summary.totals.net_cost_atoms}
                      currency={workspace.currency}
                    />
                  }
                  hint={
                    BigInt(summary.totals.refunded_atoms) > 0n ? (
                      <>
                        已退款{' '}
                        <Amount
                          atoms={summary.totals.refunded_atoms}
                          currency={workspace.currency}
                        />
                      </>
                    ) : (
                      `${summary.from} 至 ${summary.to}`
                    )
                  }
                />
                <StatCard
                  label='近 30 天请求数'
                  value={formatUsageCount(summary.totals.request_count)}
                  hint={
                    <span className='inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5'>
                      <span>计费错误 {formatUsageCount(billedErrors)} 次</span>
                      <span>·</span>
                      {gatewayRejected > 0n ? (
                        <Link
                          to='/logs'
                          className='font-medium text-[var(--status-warning)] underline underline-offset-4'
                        >
                          网关拦截 {formatUsageCount(gatewayRejected)} 次
                        </Link>
                      ) : (
                        <span>网关拦截 0 次</span>
                      )}
                    </span>
                  }
                />
                <StatCard
                  label='近 30 天 Token 总量'
                  value={formatUsageCount(totalTokens)}
                  hint={`输入 ${formatUsageCount(summary.totals.input_tokens)} · 输出 ${formatUsageCount(summary.totals.output_tokens)}`}
                />
                {!workspace.isTeamMember && (
                  <StatCard
                    label={
                      workspace.isPersonal ? '个人邀请返利' : '组织邀请返利'
                    }
                    value={
                      <span className='font-mono text-base'>
                        {workspace.org?.referral_code ?? '—'}
                      </span>
                    }
                    hint={
                      <Link
                        to='/billing'
                        search={{ tab: 'referrals' }}
                        className='underline underline-offset-4'
                      >
                        查看推荐奖励与链接
                      </Link>
                    }
                  />
                )}
              </div>

              <div className='grid grid-cols-1 gap-6 xl:grid-cols-3'>
                <SectionCard
                  title='近 30 天消费与调用趋势'
                  description={`统计区间：${summary.from} 至 ${summary.to}（按 UTC 自然日汇总）`}
                  className='xl:col-span-2'
                  actions={
                    <Button size='sm' variant='ghost' asChild>
                      <Link to='/usage'>
                        查看用量明细 <ArrowRight className='size-4' />
                      </Link>
                    </Button>
                  }
                >
                  <UsageChart
                    items={chartPoints}
                    currency={workspace.currency}
                    currencies={byCode}
                    granularity='day'
                    fromDay={summary.from || from30d}
                    toDay={summary.to || toToday}
                  />
                </SectionCard>

                <SectionCard title='热门模型消费（近 30 天）'>
                  {topModels.length === 0 ? (
                    <p className='text-sm text-muted-foreground'>
                      近 30 天暂无模型消费记录。
                    </p>
                  ) : (
                    <div className='space-y-2.5'>
                      {topModels.map((row) => (
                        <div
                          key={row.model_id}
                          className='flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm wrap-anywhere'
                        >
                          <div className='min-w-0 flex-1 basis-28'>
                            <div className='truncate font-medium'>
                              {modelNameById.get(row.model_id) ?? row.model_id}
                            </div>
                            <div className='text-xs text-muted-foreground'>
                              {formatUsageCount(row.requests)} 次请求
                            </div>
                          </div>
                          <Amount
                            className='ms-auto font-mono'
                            atoms={row.cost}
                            currency={workspace.currency}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </SectionCard>
              </div>
            </>
          )
        }}
      </QueryContent>
    </PageLayout>
  )
}
