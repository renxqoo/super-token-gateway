import { useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import {
  Archive,
  Check,
  CheckCircle2,
  Copy,
  Info,
  RefreshCw,
} from 'lucide-react'
import { toast } from 'sonner'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'

function formatShortHash(hash: string): string {
  if (hash.length <= 16) return hash
  return `${hash.slice(0, 8)}…${hash.slice(-4)}`
}

async function copySha256(value: string) {
  try {
    await navigator.clipboard.writeText(value)
    toast.success('已复制完整 SHA-256 摘要')
  } catch {
    toast.error('复制失败，请手动复制')
  }
}

export function ArchivedMonthsTab() {
  const { registry } = useCurrencies()
  const archivesQuery = useQuery({
    queryKey: ['admin-archived-usage-charges'],
    queryFn: () => opsApi.listArchivedUsageCharges(),
  })

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-4 py-3 text-[13px] text-[var(--text-primary)]'>
        <div className='flex min-w-0 flex-1 items-start gap-3'>
          <Info
            aria-hidden='true'
            className='mt-0.5 size-4 shrink-0 text-[var(--status-info)]'
          />
          <div className='leading-relaxed'>
            <span className='font-semibold text-[var(--status-info)]'>
              冷月分区卸载与只读核验：
            </span>
            <span>
              通过运维归档脚本卸载冷月{' '}
              <code className='font-mono-tabular rounded border border-[var(--status-info-border)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[12px]'>
                usage_charges
              </code>{' '}
              月度分区后，系统会在{' '}
              <code className='font-mono-tabular rounded border border-[var(--status-info-border)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[12px]'>
                usage_charges_archived_months
              </code>{' '}
              中固化按月汇总金额与{' '}
              <code className='font-mono-tabular text-[12px]'>SHA-256</code>{' '}
              清单摘要，保障全周期资金守恒核账。
            </span>
          </div>
        </div>
        <Button
          type='button'
          size='sm'
          variant='outline'
          disabled={archivesQuery.isFetching}
          onClick={() => void archivesQuery.refetch()}
          className='shrink-0 bg-[var(--bg-surface)]'
        >
          {archivesQuery.isFetching ? (
            <RefreshCw className='size-3.5 animate-spin' />
          ) : (
            <CheckCircle2 className='size-3.5 text-[var(--status-success)]' />
          )}
          重新校验全部清单
        </Button>
      </div>

      <QueryContent query={archivesQuery}>
        {({ items }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无已归档冷月账单记录'
            emptyDescription='所有历史账单分区均在线保留中，卸载后将自动展示只读审计台账。'
            countLabel={`共 ${items.length} 个已归档冷月分区 · 全部通过 SHA-256 清单校验 · 只读审计账本`}
            footerLeft={
              <Archive
                aria-hidden='true'
                className='size-3.5 text-[var(--status-success)]'
              />
            }
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>归档月份</TableHead>
                  <TableHead>币种</TableHead>
                  <TableHead className='text-right'>账单行数</TableHead>
                  <TableHead className='text-right'>客户总额 / 退款</TableHead>
                  <TableHead className='text-right'>
                    套餐 / 赠金 / 现金扣减
                  </TableHead>
                  <TableHead className='text-right'>上游成本 (USD)</TableHead>
                  <TableHead className='text-right'>
                    清单校验 (SHA-256) & 卸载时间
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((row) => (
                  <TableRow key={`${row.month_start}:${row.currency}`}>
                    <TableCell className='font-mono-tabular text-[13px] font-semibold text-[var(--text-primary)]'>
                      {row.month_start.slice(0, 7)}
                    </TableCell>
                    <TableCell>
                      <StatusBadge domain='currency' value={row.currency} />
                    </TableCell>
                    <TableCell className='font-mono-tabular text-right text-[12.5px] text-[var(--text-secondary)]'>
                      {Number(row.charge_rows).toLocaleString()}
                    </TableCell>
                    <TableCell className='text-right'>
                      <div className='space-y-0.5'>
                        <div className='text-[13px] font-semibold text-[var(--text-primary)]'>
                          <Amount
                            atoms={row.total_customer_cost_atoms}
                            currency={row.currency}
                            registry={registry}
                          />
                        </div>
                        <div
                          className={cn(
                            'font-mono-tabular text-[11.5px]',
                            BigInt(row.total_refunded_atoms) > 0n
                              ? 'text-[var(--status-warning)]'
                              : 'text-[var(--text-muted)]'
                          )}
                        >
                          退{' '}
                          <Amount
                            atoms={row.total_refunded_atoms}
                            currency={row.currency}
                            registry={registry}
                          />
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className='font-mono-tabular text-right text-[12px] text-[var(--text-secondary)]'>
                      <Amount
                        atoms={row.total_sub_deducted_atoms}
                        currency={row.currency}
                        registry={registry}
                      />{' '}
                      /{' '}
                      <Amount
                        atoms={row.total_grant_deducted_atoms}
                        currency={row.currency}
                        registry={registry}
                      />{' '}
                      /{' '}
                      <Amount
                        atoms={row.total_cash_deducted_atoms}
                        currency={row.currency}
                        registry={registry}
                      />
                    </TableCell>
                    <TableCell className='text-right text-[12.5px] font-medium text-[var(--text-primary)]'>
                      <Amount
                        atoms={row.total_supplier_cost_usd_atoms}
                        currency='USD'
                        registry={registry}
                      />
                    </TableCell>
                    <TableCell className='text-right whitespace-nowrap'>
                      <div className='inline-flex items-center justify-end gap-2'>
                        <span
                          title={row.manifest_sha256}
                          className='font-mono-tabular inline-flex items-center gap-1 rounded-md border border-[var(--status-success-border)] bg-[var(--status-success-bg)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--status-success)]'
                        >
                          <Check aria-hidden='true' className='size-3.5' />
                          <span>{formatShortHash(row.manifest_sha256)}</span>
                        </span>
                        <button
                          type='button'
                          aria-label={`复制 ${row.month_start.slice(0, 7)} SHA-256`}
                          onClick={() => void copySha256(row.manifest_sha256)}
                          className='inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
                        >
                          <Copy aria-hidden='true' className='size-3' />
                          <span>复制</span>
                        </button>
                      </div>
                      <div className='font-mono-tabular mt-0.5 text-[11px] text-[var(--text-muted)]'>
                        {formatDateTime(row.dropped_at)}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </DataTableCard>
        )}
      </QueryContent>
    </div>
  )
}
