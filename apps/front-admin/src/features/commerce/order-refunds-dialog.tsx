import { useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { type PaymentOrder } from '@/api/billing'
import { formatDateTime } from '@/lib/datetime'
import { formatFiatCents } from '@/lib/money'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Amount } from '@/components/display/amount'
import { StatusBadge } from '@/components/display/status-badge'
import { QueryContent } from '@/components/page/query-content'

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
      <DialogContent className='sm:max-w-3xl'>
        <DialogHeader>
          <DialogTitle>订单退款 / 拒付流水明细</DialogTitle>
          <DialogDescription>
            {order
              ? `订单 ${order.id} · 支付渠道 ${order.provider} · 订单金额 ${formatFiatCents(order.fiat_amount_cents, order.fiat_currency, registry)}`
              : ''}
          </DialogDescription>
        </DialogHeader>
        {order && (
          <QueryContent query={refundsQuery}>
            {({ items }) =>
              items.length === 0 ? (
                <div className='rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground'>
                  该订单暂无退款或拒付流水记录。
                </div>
              ) : (
                <div className='overflow-x-auto rounded-md border'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>类型 / 状态</TableHead>
                        <TableHead>外部退款号</TableHead>
                        <TableHead className='text-right'>法币退款</TableHead>
                        <TableHead className='text-right'>
                          扣回主额 / 赠金
                        </TableHead>
                        <TableHead>时间</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((ref) => (
                        <TableRow key={ref.id}>
                          <TableCell className='space-y-1'>
                            <Badge
                              variant={
                                ref.kind === 'CHARGEBACK'
                                  ? 'destructive'
                                  : 'outline'
                              }
                            >
                              {ref.kind}
                            </Badge>
                            <div>
                              <StatusBadge
                                domain='paymentRefund'
                                value={ref.status}
                              />
                            </div>
                          </TableCell>
                          <TableCell className='font-mono text-xs'>
                            {ref.external_refund_id ?? '—'}
                          </TableCell>
                          <TableCell className='text-right font-mono text-xs'>
                            {formatFiatCents(
                              ref.fiat_cents,
                              order.fiat_currency,
                              registry
                            )}
                          </TableCell>
                          <TableCell className='text-right font-mono text-xs'>
                            <div>
                              <Amount
                                atoms={ref.credit_atoms}
                                currency={order.credit_currency}
                                registry={registry}
                              />
                            </div>
                            <div className='text-muted-foreground'>
                              赠金{' '}
                              <Amount
                                atoms={ref.bonus_clawback_atoms}
                                currency={order.credit_currency}
                                registry={registry}
                              />
                            </div>
                          </TableCell>
                          <TableCell className='text-xs text-muted-foreground'>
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
        )}
      </DialogContent>
    </Dialog>
  )
}
