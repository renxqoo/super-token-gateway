import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { uuidSchema } from '@gateway/console-ui/lib/validation'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import {
  FilterToolbar,
  type QuickViewItem,
} from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { type SettlementCurrency } from '@gateway/kernel'
import {
  type ChargeRefundResult,
  type OrderRefundResult,
  type PaymentOrder,
  type PaymentOrderStatus,
  type PaymentProvider,
} from '@/api/billing'
import { type KeysetCursor } from '@/api/shared'
import { useCurrencies } from '@/hooks/use-currencies'
import {
  ChargeRefundResultBanner,
  OrderRefundResultBanner,
} from './order-refund-banners'
import { OrderRefundDialog } from './order-refund-dialog'
import { OrderRefundsDialog } from './order-refunds-dialog'
import { OrdersTable } from './orders-table'

function isRefundOrDisputeOrder(order: PaymentOrder): boolean {
  return (
    order.refunded_fiat_cents > 0 ||
    order.status === 'PARTIALLY_REFUNDED' ||
    order.status === 'REFUNDED' ||
    order.status === 'CHARGEBACK'
  )
}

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

  const selectedOrderId =
    refundOrderTarget?.id ?? refundHistoryOrder?.id ?? null

  return (
    <div className='space-y-4'>
      {lastOrderRefund && (
        <OrderRefundResultBanner
          order={lastOrderRefund.order}
          result={lastOrderRefund.result}
          registry={registry}
          onDismiss={() => setLastOrderRefund(null)}
        />
      )}

      {lastChargeRefund && (
        <ChargeRefundResultBanner
          currency={lastChargeRefund.currency}
          result={lastChargeRefund.result}
          registry={registry}
          onDismiss={onDismissChargeRefund}
        />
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
                <OrdersTable
                  items={visibleItems}
                  registry={registry}
                  selectedOrderId={selectedOrderId}
                  onViewRefundHistory={setRefundHistoryOrder}
                  onStartRefund={(order) => {
                    setRefundDialogNonce((prev) => prev + 1)
                    setRefundOrderTarget(order)
                  }}
                />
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
