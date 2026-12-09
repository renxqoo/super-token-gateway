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
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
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
  activeMetric,
  activeCurrency,
  activeDigits,
}: {
  item: PointSalesSummary['items'][number]
  activeMetric?: SalesMetric
  activeCurrency?: string
  activeDigits?: string
}) {
  const money = (minor: string) =>
    formatMinorPrice(minor, item.payment_currency, item.payment_minor_digits)
  return (
    <div className='space-y-3'>
      <h3 className='text-sm font-medium'>
        {item.payment_currency} · {item.order_count} 笔已入账订单
      </h3>
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-5'>
        {Object.entries(metrics).map(([key, label]) => {
          const selected =
            activeMetric === key &&
            activeCurrency === item.payment_currency &&
            activeDigits === String(item.payment_minor_digits)
          return (
            <Link
              key={key}
              to='/finance/points'
              search={
                ((prev: Record<string, unknown>) => ({
                  ...prev,
                  tab: 'sales',
                  metric: key,
                  currency: item.payment_currency,
                  digits: String(item.payment_minor_digits),
                  page: undefined,
                })) as never
              }
              className={cn(
                'rounded-xl transition-shadow hover:ring-1 hover:ring-primary focus-visible:ring-2',
                selected && 'ring-2 ring-primary'
              )}
            >
              <StatCard
                label={label}
                value={money(item[key as SalesMetric])}
                hint={selected ? '当前明细视图' : '点击查看明细 →'}
              />
            </Link>
          )
        })}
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
  const search = useSearch({ strict: false }) as {
    from?: string
    to?: string
    metric?: string
    currency?: string
    digits?: string
    page?: number
    pageSize?: number
  }
  const navigate = useNavigate()
  const { from, to, currency, digits } = search
  const page = typeof search.page === 'number' ? search.page : 1
  const pageSize = typeof search.pageSize === 'number' ? search.pageSize : 20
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
  const applyPreset = (preset: '7d' | '30d' | 'month' | 'all') => {
    if (preset === 'all') {
      void navigate({
        to: '.',
        search: { tab: 'sales', from: undefined, to: undefined } as never,
      })
      return
    }
    const now = new Date()
    const start =
      preset === 'month'
        ? new Date(now.getFullYear(), now.getMonth(), 1)
        : new Date(
            now.getTime() - (preset === '7d' ? 7 : 30) * 24 * 60 * 60 * 1000
          )
    void navigate({
      to: '.',
      search: {
        tab: 'sales',
        from: start.toISOString(),
        to: now.toISOString(),
      } as never,
    })
  }
  return (
    <PageLayout
      title='销售与预收'
      description='按付款币种统计所选付款时间内已入账的订单。预收按订单剩余付费积分折算，赠送积分不计收入。'
    >
      <div className='flex flex-wrap items-center gap-2'>
        <span className='text-xs text-muted-foreground'>快捷时间：</span>
        {(
          [
            ['7d', '近 7 天'],
            ['30d', '近 30 天'],
            ['month', '本月'],
            ['all', '全部历史'],
          ] as const
        ).map(([preset, label]) => (
          <Button
            key={preset}
            type='button'
            size='sm'
            variant={preset === 'all' && !from && !to ? 'secondary' : 'outline'}
            onClick={() => applyPreset(preset)}
          >
            {label}
          </Button>
        ))}
        <Badge variant='outline' className='text-xs font-normal'>
          {from || to
            ? `${from ? formatDateTime(from) : '起始不限'} 至 ${to ? formatDateTime(to) : '至今'}`
            : '当前统计范围：全部历史'}
        </Badge>
      </div>
      <form
        key={JSON.stringify([from, to])}
        className='flex flex-wrap items-end gap-3'
        onSubmit={(event) => {
          event.preventDefault()
          const values = new FormData(event.currentTarget)
          void navigate({
            to: '.',
            search: {
              tab: 'sales',
              from: localInputToIso(String(values.get('from') ?? ''), from),
              to: localInputToIso(String(values.get('to') ?? ''), to),
            } as never,
          })
        }}
      >
        <div className='space-y-1'>
          <Label htmlFor='points-summary-from'>付款时间起</Label>
          <Input
            id='points-summary-from'
            type='datetime-local'
            step={1}
            name='from'
            defaultValue={isoToLocalInput(from)}
          />
        </div>
        <div className='space-y-1'>
          <Label htmlFor='points-summary-to'>付款时间止</Label>
          <Input
            id='points-summary-to'
            type='datetime-local'
            step={1}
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
                <SummaryCurrency
                  key={`${item.payment_currency}:${item.payment_minor_digits}`}
                  item={item}
                  activeMetric={metric}
                  activeCurrency={currency}
                  activeDigits={digits}
                />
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
                  search={{ ...search, source: 'sales' } as never}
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
              void navigate({
                to: '.',
                search: ((prev: Record<string, unknown>) => ({
                  ...prev,
                  tab: 'sales',
                  ...patch,
                })) as never,
              })
            }
          />
        </SectionCard>
      )}
    </PageLayout>
  )
}
