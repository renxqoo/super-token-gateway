import { useQuery } from '@tanstack/react-query'
import { Link, useSearch } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { pointPurchasesApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import type { PointOrder } from '@/api/point-purchases'
import { formatDateTime } from '@/lib/datetime'
import { formatMinorPrice } from '@/lib/money'
import { statusOptions } from '@/lib/status'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatCard } from '@/components/display/stat-card'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { ResourceTable } from '@/components/resource-table'
import { pointQueueKey } from './point-order-detail'

const attentionLabels = [
  ['awaiting_credit', 'PAID', '待入账'],
  ['payment_review', 'PAYMENT_REVIEW', '付款待核对'],
  ['bonus_failures', 'BONUS_FAILURE', '赠送积分发放失败'],
  ['payment_exceptions', 'PAYMENT_EXCEPTION', '异常付款待退回'],
  ['refunds_in_progress', 'REFUND_IN_PROGRESS', '退款处理中'],
] as const

function AttentionCards() {
  const query = useQuery({
    queryKey: ['admin-point-attention'],
    queryFn: () =>
      pointPurchasesApi.queue({ state: 'ATTENTION', limit: 1, offset: 0 }),
  })
  return (
    <QueryContent query={query}>
      {(data) => (
        <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-5'>
          {attentionLabels.map(([key, state, label]) => (
            <Link
              key={key}
              to='/points/orders'
              search={{ state }}
              className='rounded-xl hover:ring-1 hover:ring-primary focus-visible:ring-2'
            >
              <StatCard label={label} value={data.attention[key]} />
            </Link>
          ))}
        </div>
      )}
    </QueryContent>
  )
}

export function PointOrdersPage() {
  const search = useSearch({ from: '/_authenticated/points/orders/' })
  const columns: ColumnDef<PointOrder>[] = [
    {
      accessorKey: 'id',
      header: '订单号',
      cell: ({ row }) => (
        <Link
          to='/points/orders/$orderId'
          params={{ orderId: row.original.id }}
          search={search}
          className='font-mono text-xs text-primary underline-offset-4 hover:underline'
        >
          {row.original.id}
        </Link>
      ),
    },
    {
      accessorKey: 'billing_account_id',
      header: '计费账户',
      cell: ({ row }) => (
        <CopyableText value={row.original.billing_account_id} />
      ),
    },
    { accessorKey: 'package_name', header: '商品' },
    {
      accessorKey: 'state',
      header: '入账状态',
      cell: ({ row }) => (
        <StatusBadge domain='pointOrder' value={row.original.state} />
      ),
    },
    {
      id: 'refund',
      header: '退款情况',
      cell: ({ row }) => {
        const order = row.original
        if (order.refund_in_progress) return '退款处理中'
        if (
          order.state === 'REFUNDED' ||
          order.refunded_minor === order.payment_minor
        )
          return '已全额退款'
        if (BigInt(order.refunded_minor) > 0n)
          return (
            '已退 ' +
            formatMinorPrice(
              order.refunded_minor,
              order.payment_currency,
              order.payment_minor_digits
            )
          )
        return '—'
      },
    },
    {
      id: 'price',
      header: '订单金额',
      cell: ({ row }) =>
        formatMinorPrice(
          row.original.payment_minor,
          row.original.payment_currency,
          row.original.payment_minor_digits
        ),
    },
    {
      id: 'points',
      header: '付费积分',
      cell: ({ row }) => (
        <Amount atoms={row.original.points_atoms} currency={SERVICE_POINTS} />
      ),
    },
    {
      accessorKey: 'created_at',
      header: '下单时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
  ]
  return (
    <PageLayout
      title='积分订单'
      description='查看订单，处理付款入账、异常付款和退款。'
    >
      <AttentionCards />
      <section aria-label='订单列表'>
        <ResourceTable
          resource={pointQueueKey}
          fetchPage={pointPurchasesApi.queue}
          columns={columns}
          getRowId={(row) => row.id}
          filters={[
            {
              key: 'state',
              label: '状态',
              options: [
                ...statusOptions('pointOrder', [
                  'ATTENTION',
                  'PENDING',
                  'PAID',
                  'PAYMENT_REVIEW',
                  'CREDITED',
                  'EXPIRED',
                ]),
                { value: 'REFUNDED', label: '未入账已退回' },
                { value: 'HAS_REFUND', label: '已完成退款' },
                ...attentionLabels
                  .slice(2)
                  .map(([, value, label]) => ({ value, label })),
              ],
            },
            { key: 'billing_account_id', label: '计费账户 ID' },
          ]}
          emptyText='暂无积分订单'
        />
      </section>
    </PageLayout>
  )
}
