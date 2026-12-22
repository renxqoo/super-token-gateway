import { useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { Archive } from 'lucide-react'
import { formatDateTime } from '@/lib/datetime'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { QueryContent } from '@/components/page/query-content'

export function ArchivedMonthsTab() {
  const { registry } = useCurrencies()
  const archivesQuery = useQuery({
    queryKey: ['admin-archived-usage-charges'],
    queryFn: () => opsApi.listArchivedUsageCharges(),
  })

  return (
    <div className='space-y-4'>
      <div className='flex items-center gap-2 text-xs text-muted-foreground'>
        <Archive className='size-4' />
        <span>
          通过运维归档脚本卸载冷月 `usage_charges` 分区后，系统会将按月汇总与
          SHA-256 校验摘要持久化至 `usage_charges_archived_months`
          以保障全周期资金守恒核账。
        </span>
      </div>

      <QueryContent query={archivesQuery}>
        {({ items }) =>
          items.length === 0 ? (
            <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
              暂无已归档冷月账单记录（所有历史账单分区均在线保留中）。
            </div>
          ) : (
            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>归档月份</TableHead>
                    <TableHead>币种</TableHead>
                    <TableHead className='text-right'>账单行数</TableHead>
                    <TableHead className='text-right'>
                      客户总额 / 退款
                    </TableHead>
                    <TableHead className='text-right'>
                      套餐 / 赠金 / 现金扣减
                    </TableHead>
                    <TableHead className='text-right'>上游成本 (USD)</TableHead>
                    <TableHead>清单校验 (SHA-256)</TableHead>
                    <TableHead>卸载时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((row) => (
                    <TableRow key={`${row.month_start}:${row.currency}`}>
                      <TableCell className='font-mono text-xs font-medium'>
                        {row.month_start.slice(0, 7)}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant='secondary'
                          className='font-mono text-xs'
                        >
                          {row.currency}
                        </Badge>
                      </TableCell>
                      <TableCell className='text-right font-mono text-xs tabular-nums'>
                        {Number(row.charge_rows).toLocaleString()}
                      </TableCell>
                      <TableCell className='text-right font-mono text-xs tabular-nums'>
                        <div>
                          <Amount
                            atoms={row.total_customer_cost_atoms}
                            currency={row.currency}
                            registry={registry}
                          />
                        </div>
                        {BigInt(row.total_refunded_atoms) > 0n && (
                          <div className='text-muted-foreground'>
                            退{' '}
                            <Amount
                              atoms={row.total_refunded_atoms}
                              currency={row.currency}
                              registry={registry}
                            />
                          </div>
                        )}
                      </TableCell>
                      <TableCell className='text-right font-mono text-xs text-muted-foreground tabular-nums'>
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
                      <TableCell className='text-right font-mono text-xs tabular-nums'>
                        <Amount
                          atoms={row.total_supplier_cost_usd_atoms}
                          currency='USD'
                          registry={registry}
                        />
                      </TableCell>
                      <TableCell>
                        <CopyableText
                          value={row.manifest_sha256}
                          className='max-w-[140px] truncate font-mono text-xs'
                        />
                      </TableCell>
                      <TableCell className='text-xs text-muted-foreground'>
                        {formatDateTime(row.dropped_at)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )
        }
      </QueryContent>
    </div>
  )
}
