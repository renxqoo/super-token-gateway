import { useNavigate, useSearch } from '@tanstack/react-router'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { ArchivedMonthsTab } from './archived-months-tab'
import { ChargesTab } from './charges-tab'
import { RequestLogsTab } from './request-logs-tab'

export function RequestLogsPage() {
  const navigate = useNavigate()
  const search = useSearch({ from: '/_authenticated/request-logs' })
  const organizationId = search.organization_id ?? ''

  function handleOrganizationIdChange(nextOrgId: string) {
    void navigate({
      to: '/request-logs',
      search: {
        ...(search.tab ? { tab: search.tab } : {}),
        ...(nextOrgId ? { organization_id: nextOrgId } : {}),
      },
    })
  }

  function handleSwitchToCharges() {
    void navigate({
      to: '/request-logs',
      search: {
        tab: 'charges',
        ...(organizationId ? { organization_id: organizationId } : {}),
      },
    })
  }

  return (
    <TabbedPageLayout
      title='请求日志与账单'
      description='全平台 API 请求链路追踪、上游故障转移诊断、账单明细退款与冷月归档核验。'
      ariaLabel='日志与账单视图'
      defaultTab='logs'
      tabs={[
        {
          value: 'logs',
          label: '全局请求日志',
          content: (
            <RequestLogsTab
              organizationId={organizationId}
              onOrganizationIdChange={handleOrganizationIdChange}
              onSwitchToCharges={handleSwitchToCharges}
            />
          ),
        },
        {
          value: 'charges',
          label: '全局账单明细',
          content: (
            <ChargesTab
              organizationId={organizationId}
              onOrganizationIdChange={handleOrganizationIdChange}
            />
          ),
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
