import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { InvitationsPage } from './invitations-page'
import { RegistrationTokenCard } from './registration-token-card'
import { UsersPage } from './users-page'

export function UsersHubPage() {
  return (
    <TabbedPageLayout
      title='用户与邀请'
      description='管理平台用户账号、邮件激活邀请以及一次性注册令牌签发。'
      ariaLabel='用户与邀请视图'
      defaultTab='users'
      tabs={[
        {
          value: 'users',
          label: '用户列表',
          content: <UsersPage />,
        },
        {
          value: 'invitations',
          label: '邀请与注册令牌',
          content: (
            <div className='space-y-6'>
              <InvitationsPage />
              <RegistrationTokenCard />
            </div>
          ),
        },
      ]}
    />
  )
}
