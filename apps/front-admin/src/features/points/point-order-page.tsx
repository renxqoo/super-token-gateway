import { Link, useParams, useSearch } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { PageLayout } from '@/components/page/page-layout'
import { PointOrderDetail } from './point-order-detail'

export function PointOrderPage() {
  const { orderId } = useParams({
    from: '/_authenticated/points/orders/$orderId',
  })
  const search = useSearch({ from: '/_authenticated/points/orders/$orderId' })
  return (
    <PageLayout
      title='积分订单详情'
      actions={
        <Button variant='outline' asChild>
          {search.source === 'sales' ? (
            <Link
              to='/points/sales'
              search={{
                from: search.from,
                to: search.to,
                metric: search.metric,
                currency: search.currency,
                digits: search.digits,
                page: search.page,
                pageSize: search.pageSize,
              }}
            >
              返回销售明细
            </Link>
          ) : (
            <Link
              to='/points/orders'
              search={{
                state: search.state,
                billing_account_id: search.billing_account_id,
                page: search.page,
                pageSize: search.pageSize,
              }}
            >
              返回订单列表
            </Link>
          )}
        </Button>
      }
    >
      <PointOrderDetail key={orderId} orderId={orderId} />
    </PageLayout>
  )
}
