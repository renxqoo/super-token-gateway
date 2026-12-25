import { useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { formatFiatCents } from '@gateway/console-ui/lib/money'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { type PaymentOrder } from '@/api/billing'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'

export function OrderRefundsDialog({
  order,
  onClose,
}: {
  order: PaymentOrder | null
  onClose: () => void
}) {
  const { registry } = useCurrencies()
  const refundsQuery = useQuery({
    queryKey: ['admin-order-refunds', order?.id],
    queryFn: () => opsApi.listOrderRefunds(order!.id),
    enabled: Boolean(order),
  })

  return (
    <Dialog open={Boolean(order)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-[680px]'>
        <DialogHeader>
          <DialogTitle>订单退款 / 拒付流水明细</DialogTitle>
          <DialogDescription>
            追踪该笔订单的全部退款与拒付记录，以及对应主余额与赠金追回金额。
          </DialogDescription>
        </DialogHeader>

        {order && (
          <div className='space-y-4'>
            <div className='token-well flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-[12px]'>
              <div className='min-w-0 space-y-0.5'>
                <CopyableText
                  value={order.id}
                  className='font-semibold text-[var(--text-primary)]'
                />
                <div className='text-[11.5px] text-[var(--text-muted)]'>
                  支付渠道{' '}
                  <span className='font-mono-tabular uppercase'>
                    {order.provider}
                  </span>
                </div>
              </div>
              <div className='text-right'>
                <div className='text-[11px] text-[var(--text-muted)]'>
                  订单总额 / 已退
                </div>
                <div className='font-mono-tabular text-[13px] font-semibold text-[var(--text-primary)]'>
                  {formatFiatCents(
                    order.fiat_amount_cents,
                    order.fiat_currency,
                    registry
                  )}
                  <span className='mx-1.5 text-[var(--text-muted)]'>/</span>
                  <span className='text-[var(--status-warning)]'>
                    {formatFiatCents(
                      order.refunded_fiat_cents,
                      order.fiat_currency,
                      registry
                    )}
                  </span>
                </div>
              </div>
            </div>

            <QueryContent query={refundsQuery}>
              {({ items }) =>
                items.length === 0 ? (
                  <EmptyState
                    title='暂无退款或拒付流水'
                    description='该订单当前未产生退款或拒付争议记录。'
                  />
                ) : (
                  <div className='max-h-80 overflow-auto rounded-xl border border-[var(--border-subtle)]'>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>类型 / 状态</TableHead>
                          <TableHead>外部退款号</TableHead>
                          <TableHead className='text-right'>法币退款</TableHead>
                          <TableHead className='text-right'>
                            扣回主额 / 赠金
                          </TableHead>
                          <TableHead className='text-right'>时间</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {items.map((ref) => (
                          <TableRow key={ref.id}>
                            <TableCell className='space-y-1'>
                              <div>
                                <Badge
                                  variant={
                                    ref.kind === 'CHARGEBACK'
                                      ? 'destructive'
                                      : 'outline'
                                  }
                                  className='font-mono-tabular text-[11px]'
                                >
                                  {ref.kind}
                                </Badge>
                              </div>
                              <div>
                                <StatusBadge
                                  domain='paymentRefund'
                                  value={ref.status}
                                  dot
                                />
                              </div>
                            </TableCell>
                            <TableCell>
                              {ref.external_refund_id ? (
                                <CopyableText value={ref.external_refund_id} />
                              ) : (
                                <span className='text-[var(--text-muted)]'>
                                  —
                                </span>
                              )}
                            </TableCell>
                            <TableCell className='font-mono-tabular text-right text-[12.5px] font-semibold whitespace-nowrap'>
                              {formatFiatCents(
                                ref.fiat_cents,
                                order.fiat_currency,
                                registry
                              )}
                            </TableCell>
                            <TableCell className='text-right text-[12px]'>
                              <div className='font-medium text-[var(--text-primary)]'>
                                <Amount
                                  atoms={ref.credit_atoms}
                                  currency={order.credit_currency}
                                  registry={registry}
                                />
                              </div>
                              <div className='text-[11.5px] text-[var(--text-muted)]'>
                                赠金{' '}
                                <Amount
                                  atoms={ref.bonus_clawback_atoms}
                                  currency={order.credit_currency}
                                  registry={registry}
                                />
                              </div>
                            </TableCell>
                            <TableCell className='font-mono-tabular text-right text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                              {formatDateTime(ref.created_at, true)}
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
        )}

        <DialogFooter>
          <Button type='button' variant='outline' onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
