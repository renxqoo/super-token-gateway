import { type UseQueryResult } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Amount } from '@gateway/console-ui/display/amount'
import { StatCard } from '@gateway/console-ui/display/stat-card'
import { type CurrencyCatalog } from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { type SettlementCurrency } from '@gateway/kernel'
import { type UsageSummaryResponse } from '@/api/billing'
import { UsageChart } from '@/components/display/usage-chart'
import { buildChartPoints, formatUsageCount } from './usage-aggregations'

export function UsageSummarySection({
  summaryQuery,
  currency,
  currencies,
  fromDay,
  toDay,
}: {
  summaryQuery: UseQueryResult<UsageSummaryResponse>
  currency: SettlementCurrency
  currencies?: CurrencyCatalog
  fromDay: string
  toDay: string
}) {
  return (
    <QueryContent query={summaryQuery}>
      {(summary) => {
        const gatewayRejected = BigInt(
          summary.totals.gateway_rejected_count ?? '0'
        )
        const billedErrors = BigInt(summary.totals.error_count)
        const totalErrors =
          summary.totals.total_error_count !== undefined
            ? BigInt(summary.totals.total_error_count)
            : billedErrors + gatewayRejected
        return (
          <>
            <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
              <StatCard
                label='净消费'
                value={
                  <Amount
                    atoms={summary.totals.net_cost_atoms}
                    currency={currency}
                  />
                }
                hint={
                  <>
                    原计费{' '}
                    <Amount
                      atoms={summary.totals.customer_cost_atoms}
                      currency={currency}
                    />
                  </>
                }
              />
              <StatCard
                label='请求数 / 异常数'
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
                    {totalErrors > 0n && (
                      <>
                        <span>·</span>
                        <span>合计异常 {formatUsageCount(totalErrors)} 次</span>
                      </>
                    )}
                  </span>
                }
              />
              <StatCard
                label='输入 / 输出 Token'
                value={formatUsageCount(
                  BigInt(summary.totals.input_tokens) +
                    BigInt(summary.totals.output_tokens)
                )}
                hint={`输入 ${formatUsageCount(summary.totals.input_tokens)} · 输出 ${formatUsageCount(summary.totals.output_tokens)}`}
              />
              <StatCard
                label='累计退款'
                value={
                  <Amount
                    atoms={summary.totals.refunded_atoms}
                    currency={currency}
                  />
                }
                hint={`${summary.from} 至 ${summary.to}`}
              />
            </div>

            <SectionCard
              title='每日消费与调用趋势'
              description={`统计区间：${summary.from} 至 ${summary.to}（按 UTC 自然日汇总）`}
            >
              <UsageChart
                items={buildChartPoints(summary.items, currency, currencies)}
                currency={currency}
                currencies={currencies}
                granularity='day'
                fromDay={summary.from || fromDay}
                toDay={summary.to || toDay}
              />
            </SectionCard>
          </>
        )
      }}
    </QueryContent>
  )
}
