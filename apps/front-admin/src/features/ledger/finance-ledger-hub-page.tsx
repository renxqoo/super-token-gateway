import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { HoldsPage } from './holds-page'
import { LedgerEntriesPage } from './ledger-entries-page'

export function FinanceLedgerHubPage() {
  return (
    <TabbedPageLayout
      title='资金预扣与账本'
      description='排查进行中与待对账资金预扣，以及复式记账账本分录。'
      ariaLabel='资金预扣与账本视图'
      defaultTab='holds'
      tabs={[
        {
          value: 'holds',
          label: '资金预扣',
          content: <HoldsPage />,
        },
        {
          value: 'entries',
          label: '账本分录',
          content: <LedgerEntriesPage />,
        },
      ]}
    />
  )
}
