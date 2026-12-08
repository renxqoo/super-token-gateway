import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { pointPurchasesApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import type { PointSalesSummary, SalesMetric } from '@/api/point-purchases'
import {
  formatDateTime,
  localInputToIso,
  isoToLocalInput,
} from '@/lib/datetime'
import { formatMinorPrice } from '@/lib/money'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Amount } from '@/components/display/amount'
import { StatCard } from '@/components/display/stat-card'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { Pager } from '@/components/resource-table/pager'

const metrics: Record<SalesMetric, string> = {
  paid_minor: '入账实收',
  refunded_minor: '已退款',
  refunding_minor: '退款处理中',
  deferred_minor: '预收负债',
  recognized_minor: '已确认收入',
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
        {Object.entries(metrics).map(([key, label]) => (
          <Link
            key={key}
            to='/points/sales'
            search={(prev) => ({
              ...prev,
              metric: key,
              currency: item.payment_currency,
              digits: String(item.payment_minor_digits),
              page: undefined,
            })}
            className='rounded-xl hover:ring-1 hover:ring-primary focus-visible:ring-2'
          >
            <StatCard label={label} value={money(item[key as SalesMetric])} />
          </Link>
        ))}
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

export function PointSalesPage() {
  const search = useSearch({ from: '/_authenticated/points/sales' })
  const navigate = useNavigate({ from: '/points/sales' })
  const { from, to, currency, digits } = search
  const page = search.page ?? 1
  const pageSize = search.pageSize ?? 20
  const metric =
    search.metric && Object.hasOwn(metrics, search.metric)
      ? (search.metric as SalesMetric)
      : undefined
  const params = {
    from,
    to,
    ...(metric &&
      currency &&
      digits !== undefined && {
        metric,
        currency,
        digits,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }),
  }

  const query = useQuery({
    queryKey: ['admin-points-summary', params],
    queryFn: () => pointPurchasesApi.summary(params),
  })
  return (
    <PageLayout
      title='销售与预收'
      description='按付款币种统计所选付款时间内已入账的订单。预收按订单剩余付费积分折算，赠送积分不计收入。'
    >
      <form
        key={JSON.stringify([from, to])}
        className='flex flex-wrap items-end gap-3'
        onSubmit={(event) => {
          event.preventDefault()
          const values = new FormData(event.currentTarget)
          void navigate({
            search: {
              from:
                localInputToIso(String(values.get('from') ?? '')) ?? undefined,
              to: localInputToIso(String(values.get('to') ?? '')) ?? undefined,
            },
          })
        }}
      >
        <div className='space-y-1'>
          <Label htmlFor='points-summary-from'>付款时间起</Label>
          <Input
            id='points-summary-from'
            type='datetime-local'
            name='from'
            defaultValue={isoToLocalInput(from)}
          />
        </div>
        <div className='space-y-1'>
          <Label htmlFor='points-summary-to'>付款时间止</Label>
          <Input
            id='points-summary-to'
            type='datetime-local'
            name='to'
            defaultValue={isoToLocalInput(to)}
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
      {query.data?.breakdown && metric && currency && digits !== undefined && (
        <SectionCard title={metrics[metric] + ' · 订单明细'}>
          <div className='grid gap-2'>
            {query.data.breakdown.items.map((row) => (
              <div
                key={row.order_id}
                className='flex flex-wrap items-center gap-4 border-b py-2 text-sm'
              >
                <Link
                  to='/points/orders/$orderId'
                  params={{ orderId: row.order_id }}
                  search={{ ...search, source: 'sales' }}
                  className='font-mono text-primary underline'
                >
                  {row.order_id}
                </Link>
                <span>{row.package_name}</span>
                <span>{formatDateTime(row.paid_at)}</span>
                <strong>
                  {formatMinorPrice(row.amount_minor, currency, Number(digits))}
                </strong>
              </div>
            ))}
            {query.data.breakdown.total === 0 && <p>没有计入此金额的订单</p>}
          </div>
          <Pager
            page={page}
            pageSize={pageSize}
            total={query.data.breakdown.total}
            hasNext={page * pageSize < query.data.breakdown.total}
            onChange={(patch) =>
              void navigate({ search: (prev) => ({ ...prev, ...patch }) })
            }
          />
        </SectionCard>
      )}
    </PageLayout>
  )
}
