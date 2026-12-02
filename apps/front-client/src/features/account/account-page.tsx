import { useEffect, useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { authApi } from '@/api'
import { type ClientSessionRow } from '@/api/auth'
import { useAuthStore } from '@/stores/auth-store'
import { formatDateTime } from '@/lib/datetime'
import { newPasswordSchema, requiredText } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import {
  ApiForm,
  ConfirmAction,
  PasswordField,
  TextField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'

const profileSchema = z.object({
  display_name: requiredText('显示名称', 120),
})

const passwordSchema = z
  .object({
    current_password: z.string().min(1, '请填写当前密码').max(128),
    new_password: newPasswordSchema,
    confirmation: z.string(),
  })
  .refine((value) => value.new_password === value.confirmation, {
    path: ['confirmation'],
    error: '两次填写的新密码不一致',
  })

export function AccountPage() {
  const meQuery = useQuery({ queryKey: ['client-me'], queryFn: authApi.me })
  const sessionsQuery = useQuery({
    queryKey: ['client-sessions'],
    queryFn: authApi.listSessions,
  })
  const setUser = useAuthStore((state) => state.setUser)
  const [revoking, setRevoking] = useState<ClientSessionRow | null>(null)

  useEffect(() => {
    if (meQuery.data?.user) setUser(meQuery.data.user)
  }, [meQuery.data?.user, setUser])

  const sessionColumns: ColumnDef<ClientSessionRow>[] = [
    {
      accessorKey: 'id',
      header: '会话 ID',
      cell: ({ row }) => <CopyableText value={row.original.id} />,
    },
    {
      accessorKey: 'ip_address',
      header: 'IP 地址',
      cell: ({ row }) => row.original.ip_address ?? '—',
    },
    {
      accessorKey: 'user_agent',
      header: '设备 / User-Agent',
      cell: ({ row }) => (
        <span className='block max-w-64 truncate'>
          {row.original.user_agent ?? '—'}
        </span>
      ),
    },
    {
      accessorKey: 'created_at',
      header: '登录时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'expires_at',
      header: '访问令牌到期',
      cell: ({ row }) => formatDateTime(row.original.expires_at),
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='outline'
          onClick={() => setRevoking(row.original)}
        >
          下线
        </Button>
      ),
    },
  ]

  return (
    <PageLayout
      title='账号与安全'
      description='管理个人资料、修改登录密码，并查看或吊销活跃的客户端登录会话。'
    >
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <SectionCard title='个人资料'>
          <QueryContent query={meQuery}>
            {({ user }) => (
              <div className='space-y-4'>
                <DetailList
                  items={[
                    { label: '邮箱', value: user.email },
                    {
                      label: '用户 ID',
                      value: <CopyableText value={user.id} />,
                    },
                  ]}
                />
                <ApiForm
                  key={user.display_name}
                  schema={profileSchema}
                  defaultValues={{ display_name: user.display_name }}
                  submitText='保存资料'
                  successText='个人资料已更新'
                  refresh={['client-me']}
                  onSubmit={(values) => authApi.updateMe(values)}
                  onDone={({ data }) => setUser(data.user)}
                >
                  {({ control }) => (
                    <div className='full'>
                      <TextField
                        control={control}
                        name='display_name'
                        label='显示名称'
                      />
                    </div>
                  )}
                </ApiForm>
              </div>
            )}
          </QueryContent>
        </SectionCard>

        <SectionCard
          title='修改密码'
          description='修改后，你在其他设备上的客户端会话将全部下线。'
        >
          <ApiForm
            schema={passwordSchema}
            defaultValues={{
              current_password: '',
              new_password: '',
              confirmation: '',
            }}
            submitText='修改密码'
            successText='密码已更新'
            refresh={['client-sessions']}
            resetOnDone
            onSubmit={({ current_password, new_password }) =>
              authApi.changePassword({ current_password, new_password })
            }
          >
            {({ control }) => (
              <>
                <div className='full'>
                  <PasswordField
                    control={control}
                    name='current_password'
                    label='当前密码'
                    autoComplete='current-password'
                  />
                </div>
                <PasswordField
                  control={control}
                  name='new_password'
                  label='新密码'
                  autoComplete='new-password'
                />
                <PasswordField
                  control={control}
                  name='confirmation'
                  label='确认新密码'
                  autoComplete='new-password'
                />
              </>
            )}
          </ApiForm>
        </SectionCard>
      </div>

      <SectionCard title='活跃登录会话'>
        <QueryContent query={sessionsQuery}>
          {({ items }) => (
            <DataGrid
              rows={items}
              columns={sessionColumns}
              getRowId={(row) => row.id}
              emptyText='暂无活跃会话'
            />
          )}
        </QueryContent>
      </SectionCard>

      {revoking && (
        <ConfirmAction
          title='下线该会话'
          description={`确认吊销会话 ${revoking.id.slice(0, 8)} 吗？`}
          confirmText='确认下线'
          destructive
          successText='会话已吊销'
          refresh={['client-sessions']}
          onConfirm={() => authApi.revokeSession(revoking.id)}
          onClose={() => setRevoking(null)}
        />
      )}
    </PageLayout>
  )
}
