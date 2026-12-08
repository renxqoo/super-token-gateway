import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { AsyncTasksPage } from './async-tasks-page'
import { HoldsPage } from './holds-page'
import { LedgerEntriesPage } from './ledger-entries-page'

export function FinanceLedgerHubPage() {
  return (
    <TabbedPageLayout
      title='账本与预扣任务'
      description='排查进行中与待对账资金预扣、长耗时异步生成任务以及复式记账账本分录。'
      ariaLabel='账本与预扣任务视图'
      defaultTab='holds'
      tabs={[
        {
          value: 'holds',
          label: '资金预扣',
          content: <HoldsPage />,
        },
        {
          value: 'async-tasks',
          label: '异步任务',
          content: <AsyncTasksPage />,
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
