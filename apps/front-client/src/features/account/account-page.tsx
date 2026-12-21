import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { authApi } from '@/api'
import { LogOut } from 'lucide-react'
import { toClientSession } from '@/api/auth'
import { useAuthStore, type OAuthAccountSummary } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { formatDateTime } from '@/lib/datetime'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'

export function AccountPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const setSession = useAuthStore((state) => state.setSession)
  const clearSession = useAuthStore((state) => state.clear)
  const resetWorkspace = useWorkspaceStore((state) => state.reset)

  const meQuery = useQuery({
    queryKey: ['client-me'],
    queryFn: () => authApi.me(),
  })

  useEffect(() => {
    if (meQuery.data) {
      setSession(toClientSession(meQuery.data))
    }
  }, [meQuery.data, setSession])

  async function handleSignOut() {
    await authApi.logout().catch(() => undefined)
    queryClient.clear()
    clearSession()
    resetWorkspace()
    void navigate({ to: '/sign-in' })
  }

  const oauthColumns: ColumnDef<OAuthAccountSummary>[] = [
    {
      accessorKey: 'provider',
      header: '登录渠道',
      cell: ({ row }) => (
        <StatusBadge domain='oauthProvider' value={row.original.provider} />
      ),
    },
    { accessorKey: 'email', header: '关联邮箱' },
    {
      accessorKey: 'created_at',
      header: '绑定时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
  ]

  return (
    <PageLayout
      title='账号与安全'
      description='查看当前登录身份、Cookie 会话有效期与已绑定的 OAuth 2.0 第三方登录方式。'
      actions={
        <Button variant='outline' onClick={() => void handleSignOut()}>
          <LogOut /> 退出登录
        </Button>
      }
    >
      <QueryContent query={meQuery}>
        {({ user, session, oauth_accounts }) => (
          <div className='space-y-6'>
            <div className='grid items-start gap-6 xl:grid-cols-2'>
              <SectionCard title='个人资料'>
                <DetailList
                  items={[
                    { label: '显示名称', value: user.name },
                    {
                      label: '邮箱',
                      value: (
                        <span className='inline-flex items-center gap-2'>
                          <span>{user.email}</span>
                          <Badge
                            variant={
                              user.email_verified ? 'secondary' : 'outline'
                            }
                          >
                            {user.email_verified ? '已验证' : '未验证'}
                          </Badge>
                        </span>
                      ),
                    },
                    {
                      label: '用户 ID',
                      value: <CopyableText value={user.id} />,
                    },
                    {
                      label: '注册时间',
                      value: formatDateTime(user.created_at),
                    },
                  ]}
                />
              </SectionCard>

              <SectionCard title='当前会话（Host-Only Cookie）'>
                <DetailList
                  items={[
                    {
                      label: '会话 ID',
                      value: <CopyableText value={session.id} />,
                    },
                    { label: '受众域', value: session.audience },
                    {
                      label: '登录时间',
                      value: formatDateTime(session.created_at),
                    },
                    {
                      label: '过期时间',
                      value: formatDateTime(session.expires_at),
                    },
                  ]}
                />
              </SectionCard>
            </div>

            <SectionCard title='已绑定的 OAuth 账号'>
              <DataGrid
                rows={oauth_accounts}
                columns={oauthColumns}
                getRowId={(row) => row.id}
                emptyText='当前账号暂未绑定 GitHub 或 Google OAuth 登录。'
              />
            </SectionCard>
          </div>
        )}
      </QueryContent>
    </PageLayout>
  )
}
