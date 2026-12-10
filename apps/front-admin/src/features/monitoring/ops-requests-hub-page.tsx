import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { AsyncTasksPage } from '@/features/ledger/async-tasks-page'
import { AdminPlaygroundPage } from '@/features/playground/playground-page'
import { ProviderPreviewPage } from '@/features/plugin-center/provider-preview-page'
import { RequestLogsPage } from './request-logs-page'

export function OpsRequestsHubPage() {
  return (
    <TabbedPageLayout
      title='请求、任务与调试'
      description='检索全链路请求日志、跟踪长耗时异步任务、在多协议调试台实测模型路由，并离线预览供应商协议转换。'
      ariaLabel='请求、任务与调试视图'
      defaultTab='logs'
      tabs={[
        {
          value: 'logs',
          label: '请求全链路日志',
          content: <RequestLogsPage />,
        },
        {
          value: 'async-tasks',
          label: '异步任务',
          content: <AsyncTasksPage />,
        },
        {
          value: 'playground',
          label: '协议调试台',
          content: <AdminPlaygroundPage />,
        },
        {
          value: 'provider-preview',
          label: '供应商预览',
          content: <ProviderPreviewPage />,
        },
      ]}
    />
  )
}
