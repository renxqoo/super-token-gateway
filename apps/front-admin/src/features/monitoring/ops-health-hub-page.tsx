import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { ChannelHealthPage } from './channel-health-page'
import { SyncPage } from './sync-page'
import { UsageMonitorPage } from './usage-monitor-page'

export function OpsHealthHubPage() {
  return (
    <TabbedPageLayout
      title='渠道 SLA 与监控'
      description='实时掌握多节点渠道健康与熔断状态、用量异常检测以及网关配置同步明细。'
      ariaLabel='渠道 SLA 与监控视图'
      defaultTab='channels'
      tabs={[
        {
          value: 'channels',
          label: '渠道 SLA',
          content: <ChannelHealthPage />,
        },
        {
          value: 'usage-monitor',
          label: '用量异常监控',
          content: <UsageMonitorPage />,
        },
        {
          value: 'sync',
          label: '配置同步',
          content: <SyncPage />,
        },
      ]}
    />
  )
}
