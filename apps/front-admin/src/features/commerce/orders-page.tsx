import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { ConservationTab } from './conservation-tab'
import { InvoicesTab } from './invoices-tab'
import { OrdersTab } from './orders-tab'

export function OrdersPage() {
  return (
    <TabbedPageLayout
      title='支付订单、发票与核账'
      description='检索法币充值与订阅订单、发起退款或拒付追回、管理全局发票导出/作废，并实时执行 I1–I6 资金守恒核账。'
      defaultTab='orders'
      tabs={[
        {
          value: 'orders',
          label: '支付订单与退款',
          content: <OrdersTab />,
        },
        {
          value: 'invoices',
          label: '全局发票',
          content: <InvoicesTab />,
        },
        {
          value: 'conservation',
          label: '资金守恒核账',
          content: <ConservationTab />,
        },
      ]}
    />
  )
}
