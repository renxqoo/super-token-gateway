import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  formatCurrencyAtoms,
  formatFiatCents,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { History, RotateCcw } from 'lucide-react'
import { type PaymentOrder, type PaymentProvider } from '@/api/billing'
import { StatusBadge } from '@/components/display/status-badge'

const PROVIDER_DISPLAY: Record<PaymentProvider, string> = {
  stripe: 'Stripe',
  alipay: 'Alipay',
  wechat: 'WeChat',
  epay: 'Epay',
}

function isRefundOrDisputeOrder(order: PaymentOrder): boolean {
  return (
    order.refunded_fiat_cents > 0 ||
    order.status === 'PARTIALLY_REFUNDED' ||
    order.status === 'REFUNDED' ||
    order.status === 'CHARGEBACK'
  )
}

type OrdersTableProps = {
  items: readonly PaymentOrder[]
  registry: CurrencyRegistry
  selectedOrderId: string | null
  onViewRefundHistory: (order: PaymentOrder) => void
  onStartRefund: (order: PaymentOrder) => void
}

export function OrdersTable({
  items,
  registry,
  selectedOrderId,
  onViewRefundHistory,
  onStartRefund,
}: OrdersTableProps) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>订单 ID / 组织</TableHead>
          <TableHead>类型 / 渠道</TableHead>
          <TableHead className='text-right'>法币金额 / 已退</TableHead>
          <TableHead className='text-right'>入账额度 (+赠金)</TableHead>
          <TableHead>状态</TableHead>
          <TableHead className='w-px text-right'>操作</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((order) => {
          const refundable =
            (order.status === 'PAID' ||
              order.status === 'PARTIALLY_REFUNDED') &&
            order.fiat_amount_cents > order.refunded_fiat_cents
          const hasRefundHistory = isRefundOrDisputeOrder(order)
          const isChargeback = order.status === 'CHARGEBACK'
          const isSelected = selectedOrderId === order.id
          return (
            <TableRow
              key={order.id}
              data-state={isSelected ? 'selected' : undefined}
            >
              <TableCell className='space-y-0.5'>
                <div>
                  <CopyableText
                    value={order.id}
                    className='font-semibold text-[var(--text-primary)]'
                  />
                </div>
                <div className='flex items-center gap-1 text-[11.5px] text-[var(--text-muted)]'>
                  <span className='shrink-0'>组织</span>
                  <CopyableText
                    value={order.organization_id}
                    className='text-[11.5px] text-[var(--text-muted)]'
                  />
                </div>
              </TableCell>

              <TableCell className='space-y-1'>
                <div className='flex items-center gap-1.5'>
                  <StatusBadge domain='paymentOrderKind' value={order.kind} />
                  <Badge
                    variant='outline'
                    className='font-mono-tabular text-[11px]'
                  >
                    {PROVIDER_DISPLAY[order.provider]}
                  </Badge>
                </div>
                <div className='font-mono-tabular text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                  {formatDateTime(order.paid_at ?? order.created_at)}
                </div>
              </TableCell>

              <TableCell className='text-right'>
                <div className='font-mono-tabular text-[13px] font-semibold whitespace-nowrap text-[var(--text-primary)]'>
                  {formatFiatCents(
                    order.fiat_amount_cents,
                    order.fiat_currency,
                    registry
                  )}
                </div>
                <div
                  className={cn(
                    'font-mono-tabular text-[11.5px] whitespace-nowrap',
                    isChargeback
                      ? 'text-[var(--status-danger)]'
                      : order.refunded_fiat_cents > 0
                        ? 'text-[var(--status-warning)]'
                        : 'text-[var(--text-muted)]'
                  )}
                >
                  {isChargeback
                    ? `拒付 ${formatFiatCents(
                        order.refunded_fiat_cents || order.fiat_amount_cents,
                        order.fiat_currency,
                        registry
                      )}`
                    : order.refunded_fiat_cents > 0
                      ? `已退 ${formatFiatCents(
                          order.refunded_fiat_cents,
                          order.fiat_currency,
                          registry
                        )}`
                      : `已退 ${formatFiatCents(
                          0,
                          order.fiat_currency,
                          registry
                        )}`}
                </div>
              </TableCell>

              <TableCell className='text-right'>
                <div
                  className={cn(
                    'text-[13px] font-medium',
                    order.status === 'REFUNDED' || isChargeback
                      ? 'text-[var(--text-muted)]'
                      : 'text-[var(--text-primary)]'
                  )}
                >
                  <Amount
                    atoms={order.credit_atoms}
                    currency={order.credit_currency}
                    registry={registry}
                  />
                </div>
                {BigInt(order.bonus_atoms) > 0n && (
                  <div className='font-mono-tabular text-[11.5px] whitespace-nowrap text-[var(--status-success)]'>
                    +
                    {formatCurrencyAtoms(
                      order.bonus_atoms,
                      order.credit_currency,
                      { registry }
                    )}{' '}
                    赠金
                  </div>
                )}
              </TableCell>

              <TableCell>
                <StatusBadge domain='paymentOrder' value={order.status} dot />
              </TableCell>

              <TableCell className='w-px text-right whitespace-nowrap'>
                <div className='inline-flex items-center justify-end gap-1'>
                  {hasRefundHistory && (
                    <Button
                      type='button'
                      size='sm'
                      variant='ghost'
                      onClick={() => onViewRefundHistory(order)}
                    >
                      <History className='size-3.5' />
                      退款流水
                    </Button>
                  )}
                  {refundable ? (
                    <Button
                      type='button'
                      size='sm'
                      variant='ghost'
                      className='font-semibold text-[var(--brand-text)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand-on-soft)]'
                      onClick={() => onStartRefund(order)}
                    >
                      <RotateCcw className='size-3.5' />
                      退款 / 拒付
                    </Button>
                  ) : !hasRefundHistory ? (
                    <span className='px-2 text-[12px] text-[var(--text-muted)]'>
                      —
                    </span>
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
