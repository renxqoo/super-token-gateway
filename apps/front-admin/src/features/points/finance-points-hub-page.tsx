import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { PointOrdersPage } from './point-orders-page'
import { PointSalesPage } from './point-sales-page'

export function FinancePointsHubPage() {
  return (
    <TabbedPageLayout
      title='积分订单与预收'
      description='处理客户积分购买订单的付款核对、入账、退款异常，并查阅分币种销售与预收确认报表。'
      ariaLabel='积分订单与预收视图'
      defaultTab='orders'
      tabs={[
        {
          value: 'orders',
          label: '积分订单',
          content: <PointOrdersPage />,
        },
        {
          value: 'sales',
          label: '销售与预收报表',
          content: <PointSalesPage />,
        },
      ]}
    />
  )
}
