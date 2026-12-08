import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { ChargesPage } from './charges-page'
import { TransactionsPage } from './transactions-page'

export function FinanceFlowsHubPage() {
  return (
    <TabbedPageLayout
      title='费用与资金流水'
      description='检索请求级计费明细与折算毛利，以及客户与上游两侧的充值、退款和调账流水。'
      ariaLabel='费用与资金流水视图'
      defaultTab='charges'
      tabs={[
        {
          value: 'charges',
          label: '费用明细',
          content: <ChargesPage />,
        },
        {
          value: 'transactions',
          label: '资金流水',
          content: <TransactionsPage />,
        },
      ]}
    />
  )
}
