import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { StatCard } from '@gateway/console-ui/display/stat-card'
import { atomsToDecimal } from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { DataGrid } from '@gateway/console-ui/table'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Download } from 'lucide-react'
import { type OrgMemberUsageItem } from '@/api/enterprise'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'

function csvEscapeCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function MemberUsagePanel({ orgId }: { orgId: string }) {
  const [days, setDays] = useState<'7' | '30' | '90'>('30')
  const { byCode } = useCurrencies()

  const query = useQuery({
    queryKey: ['client-org-member-usage', orgId, days],
    queryFn: () => {
      const now = Date.now()
      return enterpriseApi.getMemberUsage(orgId, {
        from: new Date(now - Number(days) * 86_400_000).toISOString(),
        to: new Date(now).toISOString(),
      })
    },
  })

  function exportCsv() {
    if (!query.data) return
    const { currency, items } = query.data
    const header = [
      '成员名称',
      '邮箱',
      '角色',
      '状态',
      '活跃Key数',
      '请求数',
      '失败数',
      '输入Tokens',
      '输出Tokens',
      `净消费(${currency})`,
      `配额上限(${currency})`,
      `配额剩余(${currency})`,
    ]
    const lines = [header.map(csvEscapeCell).join(',')]
    for (const item of items) {
      lines.push(
        [
          item.user_name,
          item.user_email,
          item.role,
          item.suspended ? '已暂停' : '正常',
          String(item.api_key_count),
          item.request_count,
          item.error_count,
          item.input_tokens,
          item.output_tokens,
          atomsToDecimal(item.net_cost_atoms, currency, byCode),
          item.allocated_atoms
            ? atomsToDecimal(item.allocated_atoms, currency, byCode)
            : '',
          item.allocation_remaining_atoms
            ? atomsToDecimal(item.allocation_remaining_atoms, currency, byCode)
            : '',
        ]
          .map(csvEscapeCell)
          .join(',')
      )
    }
    downloadCsv(
      `member-usage-${orgId.slice(0, 8)}-${days}d.csv`,
      lines.join('\n')
    )
  }

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <Select
          value={days}
          onValueChange={(v) => setDays(v as '7' | '30' | '90')}
        >
          <SelectTrigger className='w-36' aria-label='成员用量时间范围'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='7'>近 7 天</SelectItem>
            <SelectItem value='30'>近 30 天</SelectItem>
            <SelectItem value='90'>近 90 天</SelectItem>
          </SelectContent>
        </Select>
        <Button
          size='sm'
          variant='outline'
          disabled={!query.data || query.data.items.length === 0}
          onClick={exportCsv}
        >
          <Download className='size-3.5' /> 导出成员账单 CSV
        </Button>
      </div>

      <QueryContent query={query}>
        {(report) => {
          const cols: ColumnDef<OrgMemberUsageItem>[] = [
            {
              id: 'member',
              header: '成员',
              cell: ({ row }) => (
                <div>
                  <div className='font-medium'>
                    {row.original.user_name || row.original.user_email}
                  </div>
                  <div className='text-xs text-muted-foreground'>
                    {row.original.user_email}
                  </div>
                </div>
              ),
            },
            {
              id: 'role',
              header: '角色 / 状态',
              cell: ({ row }) => (
                <div className='flex flex-wrap items-center gap-1'>
                  <StatusBadge domain='orgRole' value={row.original.role} />
                  <StatusBadge
                    domain='memberSuspended'
                    value={row.original.suspended}
                  />
                </div>
              ),
            },
            {
              accessorKey: 'api_key_count',
              header: '活跃 Key',
              cell: ({ row }) => (
                <span className='font-mono text-xs'>
                  {row.original.api_key_count}
                </span>
              ),
            },
            {
              id: 'requests',
              header: '请求 / 异常',
              cell: ({ row }) => {
                const rejected = BigInt(
                  row.original.gateway_rejected_count ?? '0'
                )
                return (
                  <div className='space-y-0.5 font-mono text-xs'>
                    <div>
                      {Number(row.original.request_count).toLocaleString()} /{' '}
                      {Number(row.original.error_count).toLocaleString()}
                    </div>
                    {rejected > 0n && (
                      <div className='text-[11px] text-[var(--status-warning)]'>
                        网关拦截 {rejected.toLocaleString('zh-CN')} 次
                      </div>
                    )}
                  </div>
                )
              },
            },
            {
              id: 'tokens',
              header: '输入 / 输出 Tokens',
              cell: ({ row }) => (
                <span className='font-mono text-xs'>
                  {Number(row.original.input_tokens).toLocaleString()} /{' '}
                  {Number(row.original.output_tokens).toLocaleString()}
                </span>
              ),
            },
            {
              id: 'cost',
              header: '周期净消费',
              cell: ({ row }) => (
                <Amount
                  atoms={row.original.net_cost_atoms}
                  currency={report.currency}
                  className='font-mono font-medium'
                />
              ),
            },
            {
              id: 'quota',
              header: '子配额剩余 / 上限',
              cell: ({ row }) => {
                if (!row.original.allocated_atoms) {
                  return (
                    <span className='text-xs text-muted-foreground'>
                      未分配
                    </span>
                  )
                }
                const allocBig = BigInt(row.original.allocated_atoms)
                const spentBig = BigInt(
                  row.original.allocation_spent_atoms ?? '0'
                )
                const overspentBig = row.original.allocation_overspent_atoms
                  ? BigInt(row.original.allocation_overspent_atoms)
                  : spentBig > allocBig
                    ? spentBig - allocBig
                    : 0n
                if (overspentBig > 0n) {
                  const pct =
                    allocBig > 0n
                      ? Number((spentBig * 1000n) / allocBig) / 10
                      : 0
                  return (
                    <div className='space-y-1'>
                      <Badge
                        variant='destructive'
                        className='font-mono text-[10px]'
                      >
                        已超支 +
                        <Amount
                          atoms={overspentBig}
                          currency={report.currency}
                        />{' '}
                        ({pct.toFixed(1)}%)
                      </Badge>
                      <div className='font-mono text-[11px] text-muted-foreground'>
                        上限{' '}
                        <Amount
                          atoms={row.original.allocated_atoms}
                          currency={report.currency}
                        />
                      </div>
                    </div>
                  )
                }
                return (
                  <span className='font-mono text-xs'>
                    <Amount
                      atoms={row.original.allocation_remaining_atoms ?? '0'}
                      currency={report.currency}
                    />{' '}
                    /{' '}
                    <Amount
                      atoms={row.original.allocated_atoms}
                      currency={report.currency}
                    />
                  </span>
                )
              },
            },
          ]

          return (
            <div className='space-y-4'>
              <div
                className={
                  report.budget_summary
                    ? 'grid gap-3 sm:grid-cols-3'
                    : 'grid gap-3 sm:grid-cols-2'
                }
              >
                <StatCard
                  label={`近 ${days} 天成员总请求`}
                  value={Number(report.totals.request_count).toLocaleString()}
                  hint={
                    BigInt(report.totals.gateway_rejected_count ?? '0') > 0n
                      ? `计费错误 ${Number(report.totals.error_count).toLocaleString()} 次 · 网关拦截 ${BigInt(report.totals.gateway_rejected_count ?? '0').toLocaleString('zh-CN')} 次`
                      : `失败 ${Number(report.totals.error_count).toLocaleString()} 次`
                  }
                />
                <StatCard
                  label={`近 ${days} 天成员总净消费`}
                  value={
                    <Amount
                      atoms={report.totals.net_cost_atoms}
                      currency={report.currency}
                    />
                  }
                  hint={`总计 ${Number(report.totals.input_tokens).toLocaleString()} / ${Number(report.totals.output_tokens).toLocaleString()} tokens`}
                />
                {report.budget_summary && (
                  <StatCard
                    label='组织可用余额'
                    value={
                      <Amount
                        atoms={report.budget_summary.wallet_available_atoms}
                        currency={report.currency}
                      />
                    }
                    hint={
                      report.budget_summary.overallocated
                        ? '警告：成员剩余配额总和高于组织可用余额'
                        : `已分配 ${report.budget_summary.active_allocation_count} 位成员`
                    }
                  />
                )}
              </div>

              <DataGrid
                rows={report.items}
                columns={cols}
                getRowId={(item) => item.user_id}
                emptyText='暂无成员用量记录。'
              />
            </div>
          )
        }}
      </QueryContent>
    </div>
  )
}
