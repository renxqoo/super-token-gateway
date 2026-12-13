import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import { usersApi } from '@/api/users'
import { useAuthStore } from '@/stores/auth-store'
import { formatDateTime } from '@/lib/datetime'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import {
  UserEnterpriseAccounts,
  UserPersonalAccounts,
} from './user-account-tables'
import { ResetPasswordDialog } from './user-form-dialog'

const route = getRouteApi('/_authenticated/users/$userId')

export function UserDetailPage() {
  const { userId } = route.useParams()
  const { orgId } = route.useSearch()
  const currentUserId = useAuthStore((state) => state.session?.user.id)
  const [resettingPassword, setResettingPassword] = useState(false)
  const query = useQuery({
    queryKey: ['users', userId, 'detail'],
    queryFn: () => usersApi.detail(userId),
  })
  const user = query.data?.user
  const canResetPassword =
    user && user.id !== currentUserId && user.status !== 'PENDING_ACTIVATION'

  return (
    <PageLayout
      title={user ? user.display_name || user.email : '用户详情'}
      actions={
        <>
          {canResetPassword && (
            <Button
              variant='outline'
              onClick={() => setResettingPassword(true)}
            >
              重置密码
            </Button>
          )}
          <Button variant='outline' asChild>
            <Link to='/users'>返回用户列表</Link>
          </Button>
        </>
      }
    >
      <QueryContent query={query}>
        {({ user, organizations }) => (
          <div className='space-y-5'>
            <SectionCard
              title='账号信息'
              actions={<StatusBadge domain='user' value={user.status} />}
            >
              <DetailList
                className='lg:grid-cols-3'
                items={[
                  { label: '邮箱', value: user.email },
                  { label: '用户 ID', value: <CopyableText value={user.id} /> },
                  {
                    label: '平台角色',
                    value: user.is_platform_admin ? '平台管理员' : '客户',
                  },
                  { label: '创建时间', value: formatDateTime(user.created_at) },
                  {
                    label: '最近登录',
                    value: user.last_login_at
                      ? formatDateTime(user.last_login_at)
                      : null,
                  },
                ]}
              />
            </SectionCard>
            <UserPersonalAccounts
              organizations={organizations.filter(
                (org) => org.kind === 'PERSONAL'
              )}
            />
            <UserEnterpriseAccounts
              key={user.id}
              organizations={organizations.filter(
                (org) => org.kind === 'ENTERPRISE'
              )}
              preferredOrgId={orgId}
              user={user}
            />
          </div>
        )}
      </QueryContent>
      {resettingPassword && user && (
        <ResetPasswordDialog
          user={user}
          onClose={() => setResettingPassword(false)}
        />
      )}
    </PageLayout>
  )
}
