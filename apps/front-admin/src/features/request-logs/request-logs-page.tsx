import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { ArchivedMonthsTab } from './archived-months-tab'
import { ChargesTab } from './charges-tab'
import { RequestLogsTab } from './request-logs-tab'

export function RequestLogsPage() {
  return (
    <TabbedPageLayout
      title='全局请求日志与账单'
      description='按组织、模型、渠道与错误码排查全量推理请求，查看故障转移链与定价快照，导出账单 CSV、触发单笔退款并核查冷月归档。'
      defaultTab='logs'
      tabs={[
        {
          value: 'logs',
          label: '全局请求日志',
          content: <RequestLogsTab />,
        },
        {
          value: 'charges',
          label: '全局账单明细',
          content: <ChargesTab />,
        },
        {
          value: 'archives',
          label: '冷月归档',
          content: <ArchivedMonthsTab />,
        },
      ]}
    />
  )
}
