import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { billingApi, marketplaceApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import {
  ArrowRight,
  Building2,
  CreditCard,
  KeyRound,
  Sparkles,
  Terminal,
} from 'lucide-react'
import { type UsageChartPoint, type UsageDailyRollup } from '@/api/billing'
import { formatDateTime } from '@/lib/datetime'
import {
  atomsToDecimal,
  currencyBadgeLabel,
  type CurrencyCatalog,
} from '@/lib/money'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { StatCard } from '@/components/display/stat-card'
import { UsageChart } from '@/components/display/usage-chart'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'

function isoDaysAgo(days: number) {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
}

function buildDailyChartPoints(
  items: UsageDailyRollup[],
  currency: SettlementCurrency,
  currencies?: CurrencyCatalog
): UsageChartPoint[] {
  const byDay = new Map<
    string,
    {
      requests: number
      cost: bigint
      input: bigint
      output: bigint
      cacheRead: bigint
      reasoning: bigint
    }
  >()
  for (const row of items) {
    const existing = byDay.get(row.day) ?? {
      requests: 0,
      cost: 0n,
      input: 0n,
      output: 0n,
      cacheRead: 0n,
      reasoning: 0n,
    }
    existing.requests += Number(row.request_count)
    existing.cost +=
      BigInt(row.customer_cost_atoms) - BigInt(row.refunded_atoms)
    existing.input += BigInt(row.input_tokens)
    existing.output += BigInt(row.output_tokens)
    existing.cacheRead += BigInt(row.cache_read_tokens)
    existing.reasoning += BigInt(row.reasoning_tokens)
    byDay.set(row.day, existing)
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, agg]) => ({
      bucket: day,
      request_count: agg.requests,
      customer_atoms: agg.cost.toString(),
      customer_decimal: atomsToDecimal(agg.cost, currency, currencies),
      input_tokens: agg.input.toString(),
      output_tokens: agg.output.toString(),
      cached_input_tokens: agg.cacheRead.toString(),
      reasoning_tokens: agg.reasoning.toString(),
    }))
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
    queryKey: ['client-models'],
    queryFn: () => marketplaceApi.listModels(),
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

  const fmt = (n: number | string | bigint) => BigInt(n).toLocaleString('zh-CN')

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
      {workspace.isTeamMember ? (
        <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
          <StatCard
            label='组织分配总额度'
            value={
              workspace.org?.my_allocation ? (
                <Amount
                  atoms={workspace.org.my_allocation.allocated_atoms}
                  currency={workspace.org.my_allocation.currency}
                />
              ) : (
                '未分配'
              )
            }
            hint='由组织管理员分配给您的消费上限，按实际调用从组织账户扣减'
          />
          <StatCard
            label='已使用组织配额'
            value={
              workspace.org?.my_allocation ? (
                <Amount
                  atoms={workspace.org.my_allocation.spent_atoms}
                  currency={workspace.org.my_allocation.currency}
                />
              ) : (
                '0'
              )
            }
            hint='仅统计您在当前组织下的个人调用'
          />
          <StatCard
            label='剩余可用配额'
            value={
              workspace.org?.my_allocation ? (
                BigInt(workspace.org.my_allocation.overspent_atoms ?? '0') >
                  0n ||
                BigInt(workspace.org.my_allocation.spent_atoms) >
                  BigInt(workspace.org.my_allocation.allocated_atoms) ? (
                  <Badge variant='destructive' className='font-mono text-xs'>
                    已超支 +
                    <Amount
                      atoms={
                        workspace.org.my_allocation.overspent_atoms ??
                        (
                          BigInt(workspace.org.my_allocation.spent_atoms) -
                          BigInt(workspace.org.my_allocation.allocated_atoms)
                        ).toString()
                      }
                      currency={workspace.org.my_allocation.currency}
                    />
                  </Badge>
                ) : (
                  <Amount
                    atoms={workspace.org.my_allocation.remaining_atoms}
                    currency={workspace.org.my_allocation.currency}
                  />
                )
              ) : (
                '0'
              )
            }
            hint={
              workspace.org?.my_allocation ? (
                <Link to='/keys' className='underline underline-offset-4'>
                  前往创建绑定配额的 API Key
                </Link>
              ) : (
                '请联系组织管理员为您分配额度'
              )
            }
          />
          <StatCard
            label='配额有效期'
            value={
              workspace.org?.my_allocation?.expires_at
                ? formatDateTime(workspace.org.my_allocation.expires_at)
                : workspace.org?.my_allocation
                  ? '长期有效'
                  : '—'
            }
            hint='到期或被撤销后组织 Key 将自动停止扣费，不影响个人账户'
          />
        </div>
      ) : (
        <QueryContent query={walletQuery}>
          {(wallet) => (
            <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
              <StatCard
                label='总可用余额'
                value={
                  <Amount
                    atoms={wallet.available_atoms}
                    currency={wallet.currency}
                    splitMicroDecimals
                  />
                }
                hint={
                  BigInt(wallet.reserved_atoms) > 0n ? (
                    <>
                      请求预扣中{' '}
                      <Amount
                        atoms={wallet.reserved_atoms}
                        currency={wallet.currency}
                      />
                    </>
                  ) : (
                    <Link
                      to='/billing'
                      search={{ tab: 'topup' }}
                      className='underline underline-offset-4'
                    >
                      立即充值
                    </Link>
                  )
                }
              />
              <StatCard
                label='现金余额'
                value={
                  <Amount
                    atoms={wallet.cash_atoms}
                    currency={wallet.currency}
                    splitMicroDecimals
                  />
                }
                hint={
                  wallet.frozen_debt ? (
                    <span className='font-medium text-[var(--status-danger)]'>
                      欠款冻结中（需补足{' '}
                      <Amount
                        atoms={wallet.debt_atoms}
                        currency={wallet.currency}
                      />
                      ）
                    </span>
                  ) : (
                    '实时可用现金，永不过期'
                  )
                }
              />
              <StatCard
                label='有效赠金'
                value={
                  <Amount
                    atoms={wallet.grant_remaining_atoms}
                    currency={wallet.currency}
                    splitMicroDecimals
                  />
                }
                hint={
                  wallet.grants.length > 0
                    ? `${wallet.grants.length} 笔有效赠金批次`
                    : '支持兑换码与邀请返利入账'
                }
              />
              <StatCard
                label='订阅剩余额度'
                value={
                  <Amount
                    atoms={wallet.subscription_remaining_atoms}
                    currency={wallet.currency}
                    splitMicroDecimals
                  />
                }
                hint={
                  <Link
                    to='/billing'
                    search={{ tab: 'subscriptions' }}
                    className='underline underline-offset-4'
                  >
                    管理订阅套餐
                  </Link>
                }
              />
            </div>
          )}
        </QueryContent>
      )}

      {workspace.isPersonal && workspace.enterpriseQuotaOrgs.length > 0 && (
        <SectionCard
          title='我加入的组织配额'
          description='以下组织已为您分配专属调用配额。切换至对应组织后创建的 API Key 将直接消耗组织配额，与个人账户余额完全隔离。'
        >
          <div className='grid gap-3 md:grid-cols-2'>
            {workspace.enterpriseQuotaOrgs.map((ent) => {
              const alloc = ent.my_allocation!
              return (
                <div
                  key={ent.id}
                  className='flex flex-wrap items-center justify-between gap-3 rounded-md border p-3'
                >
                  <div className='min-w-0 space-y-1'>
                    <div className='flex items-center gap-2 font-medium'>
                      <Building2 className='size-4 text-primary' />
                      <span className='truncate'>{ent.name}</span>
                      <Badge
                        variant='outline'
                        className='font-mono text-[10px]'
                      >
                        {alloc.currency}
                      </Badge>
                    </div>
                    <div className='text-xs text-muted-foreground'>
                      剩余{' '}
                      <Amount
                        atoms={alloc.remaining_atoms}
                        currency={alloc.currency}
                        className='font-mono font-medium text-foreground'
                      />{' '}
                      / 总额{' '}
                      <Amount
                        atoms={alloc.allocated_atoms}
                        currency={alloc.currency}
                        className='font-mono'
                      />
                      {alloc.expires_at
                        ? ` · 到期 ${formatDateTime(alloc.expires_at)}`
                        : ''}
                    </div>
                  </div>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    onClick={() => workspace.setOrg(ent.id)}
                  >
                    切换并使用
                  </Button>
                </div>
              )
            })}
          </div>
        </SectionCard>
      )}

      <QueryContent query={summaryQuery}>
        {(summary) => {
          const chartPoints = buildDailyChartPoints(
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
                  value={fmt(summary.totals.request_count)}
                  hint={
                    <span className='inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5'>
                      <span>计费错误 {fmt(billedErrors)} 次</span>
                      <span>·</span>
                      {gatewayRejected > 0n ? (
                        <Link
                          to='/logs'
                          className='font-medium text-[var(--status-warning)] underline underline-offset-4'
                        >
                          网关拦截 {fmt(gatewayRejected)} 次
                        </Link>
                      ) : (
                        <span>网关拦截 0 次</span>
                      )}
                    </span>
                  }
                />
                <StatCard
                  label='近 30 天 Token 总量'
                  value={fmt(totalTokens)}
                  hint={`输入 ${fmt(summary.totals.input_tokens)} · 输出 ${fmt(summary.totals.output_tokens)}`}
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
                              {fmt(row.requests)} 次请求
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
