import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { billingApi } from '@/api'
import { ArrowRight, KeyRound, Sparkles, Terminal } from 'lucide-react'
import { useWorkspace } from '@/hooks/use-workspace'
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

export function OverviewPage() {
  const workspace = useWorkspace()
  const accountId = workspace.billingAccountId
  const from30d = useMemo(() => isoDaysAgo(30), [])

  const walletQuery = useQuery({
    queryKey: ['client-wallet', accountId],
    queryFn: () => billingApi.getWallet(accountId!),
    enabled: Boolean(accountId),
  })
  const summaryQuery = useQuery({
    queryKey: ['client-usage-summary', accountId, from30d],
    queryFn: () => billingApi.getUsageSummary(accountId!, { from: from30d }),
    enabled: Boolean(accountId),
  })
  const seriesQuery = useQuery({
    queryKey: ['client-usage-timeseries', accountId, 'day', from30d],
    queryFn: () =>
      billingApi.getUsageTimeseries(accountId!, {
        granularity: 'day',
        from: from30d,
      }),
    enabled: Boolean(accountId),
  })
  const byModelQuery = useQuery({
    queryKey: ['client-usage-by-model', accountId, from30d],
    queryFn: () =>
      billingApi.getUsageByModel(accountId!, { from: from30d, limit: 6 }),
    enabled: Boolean(accountId),
  })
  const byKeyQuery = useQuery({
    queryKey: ['client-usage-by-key', accountId, from30d],
    queryFn: () =>
      billingApi.getUsageByKey(accountId!, { from: from30d, limit: 6 }),
    enabled: Boolean(accountId),
  })

  const fmt = (n: number) => new Intl.NumberFormat('zh-CN').format(n)

  return (
    <PageLayout
      title='开发者概览'
      description={
        workspace.billingAccount
          ? `当前账户：${workspace.billingAccount.name}（${workspace.billingAccount.currency}）`
          : '统一多协议模型网关控制台，快速查看额度、消费与调用趋势。'
      }
      actions={
        <div className='flex flex-wrap gap-2'>
          <Button variant='outline' asChild>
            <Link to='/models'>
              <Sparkles /> 浏览模型
            </Link>
          </Button>
          <Button variant='outline' asChild>
            <Link to='/api-keys'>
              <KeyRound /> 创建 API Key
            </Link>
          </Button>
          <Button asChild>
            <Link to='/playground'>
              <Terminal /> 打开 Playground
            </Link>
          </Button>
        </div>
      }
    >
      <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
        <QueryContent query={walletQuery}>
          {(wallet) => (
            <StatCard
              label={
                wallet.enterprise_managed &&
                wallet.member_available_atoms !== undefined
                  ? '我的可用额度'
                  : '账户可用余额'
              }
              value={
                <Amount
                  atoms={
                    wallet.enterprise_managed &&
                    wallet.member_available_atoms !== undefined
                      ? wallet.member_available_atoms
                      : wallet.available_atoms
                  }
                  currency={wallet.currency}
                />
              }
              hint={
                <Link to='/billing' className='underline underline-offset-4'>
                  查看账单与批次
                </Link>
              }
            />
          )}
        </QueryContent>
        <QueryContent query={summaryQuery}>
          {(summary) => (
            <>
              <StatCard
                label='近 30 天消费'
                value={
                  <Amount
                    atoms={summary.customer_atoms}
                    currency={summary.currency}
                  />
                }
                hint={`共 ${fmt(summary.request_count)} 次计费请求`}
              />
              <StatCard
                label='近 30 天 Token 总量'
                value={fmt(summary.input_tokens + summary.output_tokens)}
                hint={`输入 ${fmt(summary.input_tokens)} · 输出 ${fmt(summary.output_tokens)}`}
              />
              <StatCard
                label='缓存命中 / 推理 Token'
                value={fmt(
                  summary.cached_input_tokens + summary.reasoning_tokens
                )}
                hint={`缓存 ${fmt(summary.cached_input_tokens)} · 推理 ${fmt(summary.reasoning_tokens)}`}
              />
            </>
          )}
        </QueryContent>
      </div>

      <SectionCard
        title='近 30 天调用与消费趋势'
        actions={
          <Button size='sm' variant='ghost' asChild>
            <Link to='/usage'>
              详细分析 <ArrowRight className='size-4' />
            </Link>
          </Button>
        }
      >
        <QueryContent query={seriesQuery}>
          {(data) => (
            <UsageChart
              items={data.items}
              currency={data.currency}
              granularity='day'
            />
          )}
        </QueryContent>
      </SectionCard>

      <div className='grid gap-6 xl:grid-cols-2'>
        <SectionCard title='热门模型消费（近 30 天）'>
          <QueryContent query={byModelQuery}>
            {({ items, currency }) =>
              items.length === 0 ? (
                <p className='text-sm text-muted-foreground'>
                  暂无模型消费记录
                </p>
              ) : (
                <div className='space-y-2.5'>
                  {items.map((row) => (
                    <div
                      key={`${row.model}:${row.operation}`}
                      className='flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm'
                    >
                      <div className='min-w-0'>
                        <div className='truncate font-medium'>{row.model}</div>
                        <div className='text-xs text-muted-foreground'>
                          {row.operation} · {fmt(row.request_count)} 次请求
                        </div>
                      </div>
                      <Amount atoms={row.customer_atoms} currency={currency} />
                    </div>
                  ))}
                </div>
              )
            }
          </QueryContent>
        </SectionCard>

        <SectionCard title='API Key 消费排行（近 30 天）'>
          <QueryContent query={byKeyQuery}>
            {({ items, currency }) =>
              items.length === 0 ? (
                <p className='text-sm text-muted-foreground'>
                  暂无 Key 消费记录
                </p>
              ) : (
                <div className='space-y-2.5'>
                  {items.map((row, idx) => (
                    <div
                      key={row.api_key_id ?? `anon-${idx}`}
                      className='flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm'
                    >
                      <div className='min-w-0'>
                        <div className='truncate font-medium'>
                          {row.key_name ?? '已删除 / 系统密钥'}
                        </div>
                        <div className='font-mono text-xs text-muted-foreground'>
                          {row.key_prefix ?? '—'} · {fmt(row.request_count)} 次
                        </div>
                      </div>
                      <Amount atoms={row.customer_atoms} currency={currency} />
                    </div>
                  ))}
                </div>
              )
            }
          </QueryContent>
        </SectionCard>
      </div>
    </PageLayout>
  )
}
