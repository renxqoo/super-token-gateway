import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { CheckCircle2, Clock, History, RotateCcw, X } from 'lucide-react'
import {
  type ChargeRefundResult,
  type OrderRefundResult,
  type PaymentOrder,
  type PaymentOrderStatus,
  type PaymentProvider,
} from '@/api/billing'
import { type KeysetCursor } from '@/api/shared'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyAtoms, formatFiatCents } from '@/lib/money'
import { cn } from '@/lib/utils'
import { uuidSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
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
import { StatusBadge } from '@/components/display/status-badge'
import { DataTableCard } from '@/components/page/data-table-card'
import { EmptyState } from '@/components/page/empty-state'
import {
  FilterToolbar,
  type QuickViewItem,
} from '@/components/page/filter-toolbar'
import { QueryContent } from '@/components/page/query-content'
import { OrderRefundDialog } from './order-refund-dialog'
import { OrderRefundsDialog } from './order-refunds-dialog'

const ORDER_STATUS_OPTIONS: readonly {
  value: PaymentOrderStatus
  label: string
}[] = [
  { value: 'PAID', label: '已支付 (PAID)' },
  { value: 'PENDING', label: '待支付 (PENDING)' },
  { value: 'PARTIALLY_REFUNDED', label: '部分退款 (PARTIALLY_REFUNDED)' },
  { value: 'REFUNDED', label: '已全额退款 (REFUNDED)' },
  { value: 'CHARGEBACK', label: '拒付争议 (CHARGEBACK)' },
  { value: 'FAILED', label: '支付失败 (FAILED)' },
  { value: 'EXPIRED', label: '已过期 (EXPIRED)' },
]

const PAYMENT_PROVIDERS: readonly { value: PaymentProvider; label: string }[] =
  [
    { value: 'stripe', label: 'Stripe' },
    { value: 'alipay', label: 'Alipay' },
    { value: 'wechat', label: 'WeChat' },
    { value: 'epay', label: 'Epay' },
  ]

const PROVIDER_DISPLAY: Record<PaymentProvider, string> = {
  stripe: 'Stripe',
  alipay: 'Alipay',
  wechat: 'WeChat',
  epay: 'Epay',
}

function formatReferralClawbackAtoms(atoms: string): string {
  const value = BigInt(atoms)
  if (value === 0n) return '0 atoms'
  return `${atoms} atoms（按推荐人组织结算币种计）`
}

function isRefundOrDisputeOrder(order: PaymentOrder): boolean {
  return (
    order.refunded_fiat_cents > 0 ||
    order.status === 'PARTIALLY_REFUNDED' ||
    order.status === 'REFUNDED' ||
    order.status === 'CHARGEBACK'
  )
}

type OrdersTabProps = {
  lastChargeRefund: {
    currency: SettlementCurrency
    result: ChargeRefundResult
  } | null
  onDismissChargeRefund: () => void
}

export function OrdersTab({
  lastChargeRefund,
  onDismissChargeRefund,
}: OrdersTabProps) {
  const { registry } = useCurrencies()
  const [statusFilter, setStatusFilter] = useState<'all' | PaymentOrderStatus>(
    'all'
  )
  const [disputeQuickView, setDisputeQuickView] = useState(false)
  const [providerFilter, setProviderFilter] = useState<'all' | PaymentProvider>(
    'all'
  )
  const [orgFilter, setOrgFilter] = useState('')
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const currentCursor = cursorStack[cursorStack.length - 1] ?? null

  const [refundOrderTarget, setRefundOrderTarget] =
    useState<PaymentOrder | null>(null)
  const [refundHistoryOrder, setRefundHistoryOrder] =
    useState<PaymentOrder | null>(null)
  const [refundDialogNonce, setRefundDialogNonce] = useState(0)
  const [lastOrderRefund, setLastOrderRefund] = useState<{
    order: PaymentOrder
    result: OrderRefundResult
  } | null>(null)

  const trimmedOrg = orgFilter.trim()
  const orgValid = !trimmedOrg || uuidSchema.safeParse(trimmedOrg).success

  const ordersQuery = useQuery({
    queryKey: [
      'admin-orders',
      statusFilter,
      providerFilter,
      trimmedOrg,
      currentCursor,
    ],
    enabled: orgValid,
    queryFn: () =>
      billingApi.listOrders({
        limit: 50,
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(providerFilter !== 'all' ? { provider: providerFilter } : {}),
        ...(trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  function resetPagination() {
    setCursorStack([null])
  }

  const quickViews: QuickViewItem[] = [
    {
      key: 'all',
      label: '全部订单',
      tone: 'brand',
      active: statusFilter === 'all' && !disputeQuickView,
      onClick: () => {
        setStatusFilter('all')
        setDisputeQuickView(false)
        resetPagination()
      },
    },
    {
      key: 'paid',
      label: '已支付',
      tone: 'success',
      active: statusFilter === 'PAID' && !disputeQuickView,
      onClick: () => {
        setStatusFilter('PAID')
        setDisputeQuickView(false)
        resetPagination()
      },
    },
    {
      key: 'pending',
      label: '待支付',
      tone: 'warning',
      active: statusFilter === 'PENDING' && !disputeQuickView,
      onClick: () => {
        setStatusFilter('PENDING')
        setDisputeQuickView(false)
        resetPagination()
      },
    },
    {
      key: 'refunded-dispute',
      label: '已退款/争议',
      tone: 'danger',
      active:
        disputeQuickView ||
        statusFilter === 'PARTIALLY_REFUNDED' ||
        statusFilter === 'REFUNDED' ||
        statusFilter === 'CHARGEBACK',
      onClick: () => {
        setStatusFilter('all')
        setDisputeQuickView(true)
        resetPagination()
      },
    },
  ]

  return (
    <div className='space-y-4'>
      {lastOrderRefund && (
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-[12.5px]',
            lastOrderRefund.result.refund_status === 'PENDING'
              ? 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
              : 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
          )}
        >
          <div className='flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1'>
            {lastOrderRefund.result.refund_status === 'PENDING' ? (
              <Clock aria-hidden='true' className='size-4 shrink-0' />
            ) : (
              <CheckCircle2 aria-hidden='true' className='size-4 shrink-0' />
            )}
            <span className='font-semibold'>
              {lastOrderRefund.result.refund_status === 'PENDING'
                ? `订单退款处理中（新状态：${lastOrderRefund.result.order_status}）`
                : `订单退款已完成（新状态：${lastOrderRefund.result.order_status}）`}
            </span>
            {lastOrderRefund.result.refund_status && (
              <StatusBadge
                domain='paymentRefund'
                value={lastOrderRefund.result.refund_status}
                dot
              />
            )}
            <span aria-hidden='true' className='opacity-50'>
              ·
            </span>
            <span className='font-mono-tabular font-medium'>
              扣回主余额 -
              {formatCurrencyAtoms(
                lastOrderRefund.result.credit_atoms,
                lastOrderRefund.order.credit_currency,
                { registry }
              )}
            </span>
            <span aria-hidden='true' className='opacity-50'>
              ·
            </span>
            <span className='font-mono-tabular font-medium'>
              赠金追回 -
              {formatCurrencyAtoms(
                lastOrderRefund.result.bonus_clawback_atoms,
                lastOrderRefund.order.credit_currency,
                { registry }
              )}
            </span>
            <span aria-hidden='true' className='opacity-50'>
              ·
            </span>
            <span className='font-mono-tabular font-medium'>
              返佣追回：
              {formatReferralClawbackAtoms(
                lastOrderRefund.result.referral_clawback_atoms
              )}
            </span>
            <span aria-hidden='true' className='opacity-50'>
              ·
            </span>
            <span className='font-medium'>
              发票作废：{lastOrderRefund.result.invoice_voided ? '是' : '否'}
            </span>
          </div>
          <Button
            type='button'
            size='icon'
            variant='ghost'
            aria-label='关闭退款结果提示'
            className='size-7 shrink-0 text-current opacity-80 hover:bg-black/5 hover:opacity-100'
            onClick={() => setLastOrderRefund(null)}
          >
            <X className='size-3.5' />
          </Button>
        </div>
      )}

      {lastChargeRefund && (
        <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-success-border)] bg-[var(--status-success-bg)] px-4 py-2.5 text-[12.5px] text-[var(--status-success)]'>
          <div className='flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1'>
            <CheckCircle2 aria-hidden='true' className='size-4 shrink-0' />
            <span className='font-semibold'>单笔费用退款成功</span>
            <span aria-hidden='true' className='opacity-50'>
              ·
            </span>
            <span className='font-mono-tabular font-medium'>
              流水 ID：{lastChargeRefund.result.transaction_id}
            </span>
            <span aria-hidden='true' className='opacity-50'>
              ·
            </span>
            <span className='font-mono-tabular font-medium'>
              退回现金{' '}
              {formatCurrencyAtoms(
                lastChargeRefund.result.cash_refund_atoms,
                lastChargeRefund.currency,
                { registry }
              )}
            </span>
            <span aria-hidden='true' className='opacity-50'>
              ·
            </span>
            <span className='font-mono-tabular font-medium'>
              退回赠金{' '}
              {formatCurrencyAtoms(
                lastChargeRefund.result.grant_refund_atoms,
                lastChargeRefund.currency,
                { registry }
              )}
            </span>
            <span aria-hidden='true' className='opacity-50'>
              ·
            </span>
            <span className='font-mono-tabular font-medium'>
              余额版本 #{lastChargeRefund.result.balance_version}
            </span>
          </div>
          <Button
            type='button'
            size='icon'
            variant='ghost'
            aria-label='关闭单笔冲正提示'
            className='size-7 shrink-0 text-current opacity-80 hover:bg-black/5 hover:opacity-100'
            onClick={onDismissChargeRefund}
          >
            <X className='size-3.5' />
          </Button>
        </div>
      )}

      <FilterToolbar quickViews={quickViews}>
        <Select
          value={statusFilter}
          onValueChange={(value) => {
            setStatusFilter(value as 'all' | PaymentOrderStatus)
            setDisputeQuickView(false)
            resetPagination()
          }}
        >
          <SelectTrigger className='w-52' aria-label='订单状态筛选'>
            <SelectValue placeholder='全部状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部状态</SelectItem>
            {ORDER_STATUS_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={providerFilter}
          onValueChange={(value) => {
            setProviderFilter(value as 'all' | PaymentProvider)
            resetPagination()
          }}
        >
          <SelectTrigger className='w-40' aria-label='支付渠道筛选'>
            <SelectValue placeholder='全部渠道' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部渠道</SelectItem>
            {PAYMENT_PROVIDERS.map((provider) => (
              <SelectItem key={provider.value} value={provider.value}>
                {provider.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Input
          value={orgFilter}
          onChange={(event) => {
            setOrgFilter(event.target.value)
            resetPagination()
          }}
          placeholder='按组织 UUID 筛选…'
          aria-label='按组织 UUID 筛选'
          className='font-mono-tabular w-64 text-[12.5px]'
          spellCheck={false}
        />

        {!orgValid && (
          <span className='text-[12px] font-medium text-[var(--status-danger)]'>
            请输入完整有效的组织 UUID
          </span>
        )}
      </FilterToolbar>

      {!orgValid ? (
        <EmptyState
          title='组织 UUID 格式无效'
          description='请修正无效的组织 UUID 筛选条件后再查询支付订单。'
        />
      ) : (
        <QueryContent query={ordersQuery}>
          {({ items, next_cursor }) => {
            const visibleItems = disputeQuickView
              ? items.filter(isRefundOrDisputeOrder)
              : items
            return (
              <DataTableCard
                isEmpty={visibleItems.length === 0}
                emptyTitle='暂无匹配的支付订单'
                emptyDescription='当前筛选条件下未找到法币充值或订阅订单记录。'
                countLabel={`本页 ${visibleItems.length} 条 · Keyset 游标分页`}
                hasPrev={cursorStack.length > 1}
                hasNext={Boolean(next_cursor)}
                onPrev={() =>
                  setCursorStack((prev) =>
                    prev.length > 1 ? prev.slice(0, -1) : prev
                  )
                }
                onNext={() => {
                  if (next_cursor) {
                    setCursorStack((prev) => [...prev, next_cursor])
                  }
                }}
              >
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>订单 ID / 组织</TableHead>
                      <TableHead>类型 / 渠道</TableHead>
                      <TableHead className='text-right'>
                        法币金额 / 已退
                      </TableHead>
                      <TableHead className='text-right'>
                        入账额度 (+赠金)
                      </TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead className='w-px text-right'>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleItems.map((order) => {
                      const refundable =
                        (order.status === 'PAID' ||
                          order.status === 'PARTIALLY_REFUNDED') &&
                        order.fiat_amount_cents > order.refunded_fiat_cents
                      const hasRefundHistory = isRefundOrDisputeOrder(order)
                      const isChargeback = order.status === 'CHARGEBACK'
                      const isSelected =
                        refundOrderTarget?.id === order.id ||
                        refundHistoryOrder?.id === order.id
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
                              <StatusBadge
                                domain='paymentOrderKind'
                                value={order.kind}
                              />
                              <Badge
                                variant='outline'
                                className='font-mono-tabular text-[11px]'
                              >
                                {PROVIDER_DISPLAY[order.provider]}
                              </Badge>
                            </div>
                            <div className='font-mono-tabular text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                              {formatDateTime(
                                order.paid_at ?? order.created_at
                              )}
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
                                    order.refunded_fiat_cents ||
                                      order.fiat_amount_cents,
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
                            <StatusBadge
                              domain='paymentOrder'
                              value={order.status}
                              dot
                            />
                          </TableCell>

                          <TableCell className='w-px text-right whitespace-nowrap'>
                            <div className='inline-flex items-center justify-end gap-1'>
                              {hasRefundHistory && (
                                <Button
                                  type='button'
                                  size='sm'
                                  variant='ghost'
                                  onClick={() => setRefundHistoryOrder(order)}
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
                                  onClick={() => {
                                    setRefundDialogNonce((prev) => prev + 1)
                                    setRefundOrderTarget(order)
                                  }}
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
              </DataTableCard>
            )
          }}
        </QueryContent>
      )}

      {refundOrderTarget && (
        <OrderRefundDialog
          key={`${refundOrderTarget.id}-${refundDialogNonce}`}
          order={refundOrderTarget}
          onClose={() => setRefundOrderTarget(null)}
          onCompleted={(order, result) => setLastOrderRefund({ order, result })}
        />
      )}

      <OrderRefundsDialog
        order={refundHistoryOrder}
        onClose={() => setRefundHistoryOrder(null)}
      />
    </div>
  )
}
