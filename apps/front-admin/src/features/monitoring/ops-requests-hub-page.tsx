import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { AdminPlaygroundPage } from '@/features/playground/playground-page'
import { ProviderPreviewPage } from '@/features/plugin-center/provider-preview-page'
import { RequestLogsPage } from './request-logs-page'

export function OpsRequestsHubPage() {
  return (
    <TabbedPageLayout
      title='请求日志与调试台'
      description='检索全链路请求与故障日志、在多协议调试台实测模型路由，并离线预览供应商协议转换。'
      ariaLabel='请求日志与调试台视图'
      defaultTab='logs'
      tabs={[
        {
          value: 'logs',
          label: '请求全链路日志',
          content: <RequestLogsPage />,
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
