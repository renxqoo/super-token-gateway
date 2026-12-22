import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { type AnalyticsGroupBy } from '@/api/ops'
import {
  atomsToDecimal,
  currencySymbolFor,
  formatCurrencyAtoms,
} from '@/lib/money'
import { useCurrencies } from '@/hooks/use-currencies'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Amount } from '@/components/display/amount'
import { SectionCard } from '@/components/page/section-card'

const GROUP_OPTIONS: readonly { value: AnalyticsGroupBy; label: string }[] = [
  { value: 'day', label: '按日' },
  { value: 'model', label: '按模型' },
  { value: 'channel', label: '按渠道' },
  { value: 'org', label: '按组织' },
  { value: 'currency', label: '按币种' },
]

export function OverviewAnalyticsPanel({
  from,
  to,
}: {
  from: string
  to: string
}) {
  const { registry } = useCurrencies()
  const [groupBy, setGroupBy] = useState<AnalyticsGroupBy>('day')

  const query = useQuery({
    queryKey: ['admin-analytics-timeseries', from, to, groupBy],
    queryFn: () =>
      opsApi.getAnalyticsTimeseries({ from, to, group_by: groupBy }),
    retry: false,
  })

  const data = query.data
  const reportingCurrency = data?.reporting_base_currency ?? 'USD'
  const reportingSymbol = currencySymbolFor(reportingCurrency, registry)

  const chartData = useMemo(() => {
    if (!data) return []
    return data.timeseries.map((point) => ({
      day: point.day,
      revenue: Number(
        atomsToDecimal(point.net_revenue_reporting_atoms, reportingCurrency, {
          registry,
        })
      ),
      cost: Number(
        atomsToDecimal(point.supplier_cost_reporting_atoms, reportingCurrency, {
          registry,
        })
      ),
      margin: Number(
        atomsToDecimal(point.gross_margin_reporting_atoms, reportingCurrency, {
          registry,
        })
      ),
      requests: Number(point.request_count),
    }))
  }, [data, reportingCurrency, registry])

  if (!data) return null

  return (
    <SectionCard
      title='多维时序与分组分析'
      description={`统一按基准币种 ${reportingCurrency} 折算分析营收、成本、毛利与 Token 消耗（${data.from} 至 ${data.to}）。`}
      actions={
        <div
          className='flex flex-wrap items-center gap-1'
          role='group'
          aria-label='分析维度切换'
        >
          {GROUP_OPTIONS.map((option) => (
            <Button
              key={option.value}
              type='button'
              size='sm'
              variant={groupBy === option.value ? 'default' : 'outline'}
              onClick={() => setGroupBy(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      }
    >
      {chartData.length > 0 && (
        <div className='h-64 w-full'>
          <ResponsiveContainer width='100%' height='100%'>
            <BarChart
              data={chartData}
              margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
            >
              <CartesianGrid strokeDasharray='3 3' className='stroke-muted' />
              <XAxis
                dataKey='day'
                tick={{ fontSize: 11 }}
                tickFormatter={(value: string) => value.slice(5)}
              />
              <YAxis
                tick={{ fontSize: 11 }}
                tickFormatter={(value: number) => `${reportingSymbol}${value}`}
              />
              <Tooltip
                formatter={(value) =>
                  `${reportingSymbol}${Number(value ?? 0).toFixed(4)}`
                }
              />
              <Legend />
              <Bar
                dataKey='revenue'
                name={`净营收 (${reportingCurrency})`}
                fill='var(--color-chart-1, #2563eb)'
                radius={[4, 4, 0, 0]}
              />
              <Bar
                dataKey='cost'
                name={`上游成本 (${reportingCurrency})`}
                fill='var(--color-chart-2, #f59e0b)'
                radius={[4, 4, 0, 0]}
              />
              <Bar
                dataKey='margin'
                name={`毛利 (${reportingCurrency})`}
                fill='var(--color-chart-3, #10b981)'
                radius={[4, 4, 0, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      {data.breakdown.length === 0 ? (
        <div className='rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground'>
          所选时间范围内暂无用量汇总数据。
        </div>
      ) : (
        <div className='overflow-x-auto rounded-md border'>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  {GROUP_OPTIONS.find((item) => item.value === groupBy)
                    ?.label ?? '分组'}
                </TableHead>
                <TableHead className='text-right'>请求 / 异常</TableHead>
                <TableHead className='text-right'>输入 / 输出 Token</TableHead>
                <TableHead className='text-right'>
                  折算净营收（{reportingCurrency}）
                </TableHead>
                <TableHead className='text-right'>
                  上游成本（{reportingCurrency}）
                </TableHead>
                <TableHead className='text-right'>
                  综合毛利（{reportingCurrency}）
                </TableHead>
                <TableHead className='text-right'>
                  平台补贴（{reportingCurrency}）
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.breakdown.map((row) => (
                <TableRow key={row.key}>
                  <TableCell>
                    <div className='font-medium'>{row.label}</div>
                    {row.secondary_label && (
                      <div className='text-xs text-muted-foreground'>
                        {row.secondary_label}
                      </div>
                    )}
                    {row.currency && groupBy !== 'currency' && (
                      <div className='text-[11px] text-muted-foreground'>
                        原生净营收：
                        {formatCurrencyAtoms(
                          row.net_revenue_atoms,
                          row.currency,
                          { registry }
                        )}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className='text-right font-mono text-xs tabular-nums'>
                    {Number(row.request_count).toLocaleString()} /{' '}
                    {Number(row.error_count).toLocaleString()}
                  </TableCell>
                  <TableCell className='text-right font-mono text-xs tabular-nums'>
                    {Number(row.input_tokens).toLocaleString()} /{' '}
                    {Number(row.output_tokens).toLocaleString()}
                  </TableCell>
                  <TableCell className='text-right text-sm'>
                    <Amount
                      atoms={row.net_revenue_reporting_atoms}
                      currency={reportingCurrency}
                      registry={registry}
                    />
                  </TableCell>
                  <TableCell className='text-right text-sm'>
                    <Amount
                      atoms={row.supplier_cost_reporting_atoms}
                      currency={reportingCurrency}
                      registry={registry}
                    />
                  </TableCell>
                  <TableCell className='text-right text-sm font-medium'>
                    <Amount
                      atoms={row.gross_margin_reporting_atoms}
                      currency={reportingCurrency}
                      registry={registry}
                      showSign
                    />
                  </TableCell>
                  <TableCell className='text-right text-sm'>
                    <Amount
                      atoms={row.subsidy_reporting_atoms}
                      currency={reportingCurrency}
                      registry={registry}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </SectionCard>
  )
}
