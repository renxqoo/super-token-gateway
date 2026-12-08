import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { parityApi } from '@/api'
import { Building2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { ApplicationsPage } from './applications-page'
import { OpeningForm, OpeningsPage } from './openings-page'
import { EnterpriseOperationsPage } from './operations-page'
import { EnterpriseOverrunsPage } from './overruns-page'

export function OrganizationsHubPage() {
  const navigate = useNavigate()
  const [openingOpen, setOpeningOpen] = useState(false)
  const actionItems = useQuery({
    queryKey: ['overview-action-items'],
    queryFn: parityApi.getOverviewActionItems,
    retry: false,
  })
  const pendingApps = actionItems.data?.pending_enterprise_apps ?? 0

  return (
    <>
      <TabbedPageLayout
        title='组织与企业'
        description='统一管理个人与企业组织、企业开通审批、平台直开记录以及企业超额处置。'
        ariaLabel='组织与企业视图'
        defaultTab='directory'
        actions={
          <Button onClick={() => setOpeningOpen(true)}>
            <Building2 /> 平台开通企业
          </Button>
        }
        tabs={[
          {
            value: 'directory',
            label: '组织目录',
            content: <EnterpriseOperationsPage />,
          },
          {
            value: 'applications',
            label: '开通审批',
            badge:
              pendingApps > 0 ? (
                <Badge
                  variant='destructive'
                  className='px-1.5 py-0 text-[11px] tabular-nums'
                >
                  {pendingApps}
                </Badge>
              ) : undefined,
            content: <ApplicationsPage />,
          },
          {
            value: 'openings',
            label: '平台开通记录',
            content: <OpeningsPage />,
          },
          {
            value: 'overruns',
            label: '企业超额',
            content: <EnterpriseOverrunsPage />,
          },
        ]}
      />
      <Sheet open={openingOpen} onOpenChange={setOpeningOpen}>
        <SheetContent className='w-full overflow-y-auto sm:max-w-xl'>
          <SheetHeader>
            <SheetTitle>平台开通企业</SheetTitle>
            <SheetDescription>
              由平台直接开通企业组织与计费账户。若所有者尚未注册，系统将自动发送邮件邀请。
            </SheetDescription>
          </SheetHeader>
          <div className='mt-4 px-4 pb-6'>
            <OpeningForm
              onCreated={(id) => {
                setOpeningOpen(false)
                void navigate({
                  to: '/organizations',
                  search: { tab: 'openings', id } as never,
                })
              }}
            />
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
