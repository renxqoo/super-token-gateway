import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { pointPurchasesApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import type { PointOrder, PointSalesSummary } from '@/api/point-purchases'
import { formatDateTime, localInputToIso } from '@/lib/datetime'
import { formatMinorPrice } from '@/lib/money'
import { statusOptions } from '@/lib/status'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailSheet } from '@/components/display/detail-sheet'
import { StatCard } from '@/components/display/stat-card'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { ResourceTable } from '@/components/resource-table'
import { PointAnchorsSection, PointPackagesSection } from './point-offers'
import { PointOrderDetail, pointQueueKey } from './point-order-detail'

const attentionLabels = [
  ['awaiting_credit', '待入账'],
  ['payment_review', '付款待核对'],
  ['bonus_failures', '赠送积分发放失败'],
  ['payment_exceptions', '异常付款待退回'],
  ['refunds_in_progress', '退款处理中'],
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
          {attentionLabels.map(([key, label]) => (
            <StatCard key={key} label={label} value={data.attention[key]} />
          ))}
        </div>
      )}
    </QueryContent>
  )
}

function SummaryCurrency({
  item,
}: {
  item: PointSalesSummary['items'][number]
}) {
  const money = (minor: string) =>
    formatMinorPrice(minor, item.payment_currency, item.payment_minor_digits)
  return (
    <div className='space-y-3'>
      <h3 className='text-sm font-medium'>
        {item.payment_currency} · {item.order_count} 笔已入账订单
      </h3>
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-5'>
        <StatCard label='入账实收' value={money(item.paid_minor)} />
        <StatCard label='已退款' value={money(item.refunded_minor)} />
        <StatCard
          label='退款处理中'
          value={money(item.refunding_minor)}
          hint='按尚未确认收入、尚未退款的实收金额计入'
        />
        <StatCard label='预收负债' value={money(item.deferred_minor)} />
        <StatCard
          label='已确认收入'
          value={money(item.recognized_minor)}
          hint='按已结算的付费积分和原订单单价计算'
        />
      </div>
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-3'>
        {(
          [
            ['已发放赠送', item.bonus.issued_atoms],
            ['赠送剩余', item.bonus.remaining_atoms],
            ['赠送已过期', item.bonus.expired_atoms],
            ['退款收回赠送', item.bonus.clawed_back_atoms],
            ['其他调减赠送', item.bonus.other_adjusted_atoms],
          ] as const
        ).map(([label, atoms]) => (
          <StatCard
            key={label}
            label={label}
            value={<Amount atoms={atoms} currency={SERVICE_POINTS} />}
          />
        ))}
        <StatCard
          label='赠送已消耗'
          value={
            <Amount
              atoms={item.bonus.consumed_atoms}
              currency={SERVICE_POINTS}
            />
          }
          hint={`按下单锚定价折合 ${money(item.bonus.consumed_minor)}`}
        />
      </div>
    </div>
  )
}

function SalesSummary() {
  const [draft, setDraft] = useState({ from: '', to: '' })
  const [range, setRange] = useState<{ from?: string; to?: string }>({})
  const query = useQuery({
    queryKey: ['admin-points-summary', range],
    queryFn: () => pointPurchasesApi.summary(range),
  })
  return (
    <SectionCard
      title='积分销售与预收'
      description='按付款币种统计所选付款时间内已入账的订单。预收按订单剩余付费积分折算，赠送积分不计收入。'
    >
      <form
        className='flex flex-wrap items-end gap-3'
        onSubmit={(event) => {
          event.preventDefault()
          setRange({
            from: localInputToIso(draft.from) ?? undefined,
            to: localInputToIso(draft.to) ?? undefined,
          })
        }}
      >
        <div className='space-y-1'>
          <Label htmlFor='points-summary-from'>付款时间起</Label>
          <Input
            id='points-summary-from'
            type='datetime-local'
            value={draft.from}
            onChange={(event) =>
              setDraft((value) => ({ ...value, from: event.target.value }))
            }
          />
        </div>
        <div className='space-y-1'>
          <Label htmlFor='points-summary-to'>付款时间止</Label>
          <Input
            id='points-summary-to'
            type='datetime-local'
            value={draft.to}
            onChange={(event) =>
              setDraft((value) => ({ ...value, to: event.target.value }))
            }
          />
        </div>
        <Button type='submit' variant='outline'>
          统计
        </Button>
      </form>
      <QueryContent query={query}>
        {(data) =>
          data.items.length === 0 ? (
            <p className='text-sm text-muted-foreground'>
              所选时间内没有已入账订单
            </p>
          ) : (
            <div className='space-y-6'>
              {data.items.map((item) => (
                <SummaryCurrency key={item.payment_currency} item={item} />
              ))}
            </div>
          )
        }
      </QueryContent>
    </SectionCard>
  )
}

export function PointsPage() {
  const [openOrder, setOpenOrder] = useState<string | null>(null)
  const columns: ColumnDef<PointOrder>[] = [
    {
      accessorKey: 'id',
      header: '订单号',
      cell: ({ row }) => (
        <Button
          variant='link'
          className='h-auto p-0 font-mono text-xs'
          onClick={() => setOpenOrder(row.original.id)}
        >
          {row.original.id}
        </Button>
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
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='pointOrder' value={row.original.state} />
      ),
    },
    {
      id: 'price',
      header: '实付',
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
      title='积分运营'
      description='维护积分锚定价与商品，处理付款入账、原路退款和异常付款，查看积分销售与预收。'
    >
      <AttentionCards />
      <SectionCard title='积分订单'>
        <ResourceTable
          resource={pointQueueKey}
          fetchPage={pointPurchasesApi.queue}
          columns={columns}
          getRowId={(row) => row.id}
          filters={[
            {
              key: 'state',
              label: '状态',
              options: statusOptions('pointOrder', [
                'ATTENTION',
                'PENDING',
                'PAID',
                'PAYMENT_REVIEW',
                'CREDITED',
                'REFUNDED',
                'EXPIRED',
              ]),
            },
            { key: 'billing_account_id', label: '计费账户 ID' },
          ]}
          emptyText='暂无积分订单'
        />
      </SectionCard>
      <SalesSummary />
      <PointAnchorsSection />
      <PointPackagesSection />
      <DetailSheet
        open={openOrder !== null}
        onClose={() => setOpenOrder(null)}
        title='积分订单'
        description='核对付款、入账、退款与渠道结算'
      >
        {openOrder && <PointOrderDetail key={openOrder} orderId={openOrder} />}
      </DetailSheet>
    </PageLayout>
  )
}
