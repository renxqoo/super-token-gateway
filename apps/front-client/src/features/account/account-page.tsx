import { useEffect, useMemo, useState } from 'react'
import { z } from 'zod'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { authApi } from '@/api'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import {
  ConfirmAction,
  PasswordField,
  TextField,
} from '@gateway/console-ui/form'
import { useApiMutation } from '@gateway/console-ui/hooks/use-api-mutation'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { requiredText } from '@gateway/console-ui/lib/validation'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { DataGrid } from '@gateway/console-ui/table'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Checkbox } from '@gateway/console-ui/ui/checkbox'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
} from '@gateway/console-ui/ui/form'
import { Loader2, LogOut } from 'lucide-react'
import { toast } from 'sonner'
import { type AuthSessionRecord, toClientSession } from '@/api/auth'
import {
  useAuthStore,
  type ClientUser,
  type OAuthAccountSummary,
} from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { EmailVerificationCard } from './email-verification-card'

const profileSecuritySchema = z
  .object({
    name: requiredText('显示名称', 120),
    current_password: z.string().max(128, '当前密码不能超过 128 个字符'),
    new_password: z.string().max(128, '新密码不能超过 128 个字符'),
    revoke_other_sessions: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (values.new_password.length > 0 && values.new_password.length < 8) {
      ctx.addIssue({
        code: 'custom',
        path: ['new_password'],
        message: '新密码至少 8 个字符',
      })
    }
  })

type ProfileSecurityFormValues = z.infer<typeof profileSecuritySchema>

function ProfileSecurityForm({
  user,
  oauthAccounts,
}: {
  user: ClientUser
  oauthAccounts: OAuthAccountSummary[]
}) {
  const setSession = useAuthStore((state) => state.setSession)
  const form = useForm<ProfileSecurityFormValues>({
    resolver: zodResolver(profileSecuritySchema),
    defaultValues: {
      name: user.name,
      current_password: '',
      new_password: '',
      revoke_other_sessions: false,
    },
  })

  const mutation = useApiMutation({
    mutationFn: (values: ProfileSecurityFormValues) =>
      authApi.updateMe({
        name: values.name.trim(),
        ...(values.new_password ? { new_password: values.new_password } : {}),
        ...(values.current_password
          ? { current_password: values.current_password }
          : {}),
        revoke_other_sessions: values.revoke_other_sessions,
      }),
    successText: '账号资料已更新',
    refresh: ['client-me', 'client-sessions'],
    inlineError: true,
    onDone: ({ data }) => {
      setSession({
        user: data.user,
        session: data.session,
        oauthAccounts,
      })
      form.reset({
        name: data.user.name,
        current_password: '',
        new_password: '',
        revoke_other_sessions: false,
      })
      if (data.revoked_other_sessions > 0) {
        toast.info(`已同时踢出 ${data.revoked_other_sessions} 个其他活跃会话`)
      }
    },
  })

  return (
    <Form {...form}>
      <form
        noValidate
        className='space-y-4'
        onSubmit={(event) => {
          event.stopPropagation()
          void form.handleSubmit((values) => {
            if (!mutation.isPending) mutation.mutate(values)
          })(event)
        }}
      >
        <fieldset
          disabled={mutation.isPending}
          className='grid min-w-0 gap-4 sm:grid-cols-2 [&>.full]:sm:col-span-2'
        >
          <div className='full'>
            <TextField
              control={form.control}
              name='name'
              label='显示名称'
              placeholder='请输入显示名称'
            />
          </div>
          <PasswordField
            control={form.control}
            name='current_password'
            label='当前密码'
            autoComplete='current-password'
            description='修改密码时必填（仅通过 OAuth 首次设密可留空）。'
          />
          <PasswordField
            control={form.control}
            name='new_password'
            label='新密码（留空表示不修改）'
            autoComplete='new-password'
            description='至少 8 个字符，最多 128 个字符。'
          />
          <div className='full'>
            <FormField
              control={form.control}
              name='revoke_other_sessions'
              render={({ field }) => (
                <FormItem className='flex items-start gap-3 rounded-md border p-3'>
                  <FormControl>
                    <Checkbox
                      checked={field.value}
                      onCheckedChange={(checked) =>
                        field.onChange(checked === true)
                      }
                    />
                  </FormControl>
                  <div className='space-y-0.5 leading-none'>
                    <FormLabel>保存后踢出其他设备上的活跃会话</FormLabel>
                    <FormDescription>
                      勾选后将立即吊销除当前浏览器之外的所有登录会话。
                    </FormDescription>
                  </div>
                </FormItem>
              )}
            />
          </div>
        </fieldset>

        {mutation.isError && <ErrorAlert error={mutation.error} write />}

        <div className='flex justify-end'>
          <Button type='submit' disabled={mutation.isPending}>
            {mutation.isPending && <Loader2 className='animate-spin' />}
            保存资料与密码
          </Button>
        </div>
      </form>
    </Form>
  )
}

export function AccountPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const setSession = useAuthStore((state) => state.setSession)
  const clearSession = useAuthStore((state) => state.clear)
  const resetWorkspace = useWorkspaceStore((state) => state.reset)
  const [revokingSession, setRevokingSession] =
    useState<AuthSessionRecord | null>(null)
  const [unlinkingOAuth, setUnlinkingOAuth] =
    useState<OAuthAccountSummary | null>(null)

  const meQuery = useQuery({
    queryKey: ['client-me'],
    queryFn: () => authApi.me(),
  })

  const sessionsQuery = useQuery({
    queryKey: ['client-sessions'],
    queryFn: () => authApi.listSessions(),
  })

  const oauthProvidersQuery = useQuery({
    queryKey: ['oauth-providers'],
    queryFn: () => authApi.getOAuthProviders(),
    staleTime: 60_000,
    retry: false,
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

  const hasPassword = meQuery.data?.has_password ?? true
  const oauthCount = meQuery.data?.oauth_accounts.length ?? 0
  const canUnlinkOAuth = hasPassword || oauthCount > 1
  const oauthConfigured = Boolean(
    oauthProvidersQuery.data?.github || oauthProvidersQuery.data?.google
  )
  const oauthDisabledOnPlatform =
    oauthProvidersQuery.isSuccess && !oauthConfigured

  const oauthColumns = useMemo<ColumnDef<OAuthAccountSummary>[]>(
    () => [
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
      {
        id: 'actions',
        header: '操作',
        cell: ({ row: { original } }) => (
          <Button
            size='sm'
            variant='outline'
            disabled={!canUnlinkOAuth}
            title={
              canUnlinkOAuth
                ? undefined
                : '请先设置登录密码或绑定其他 OAuth 账号后再解绑唯一登录方式'
            }
            onClick={() => setUnlinkingOAuth(original)}
          >
            解绑
          </Button>
        ),
      },
    ],
    [canUnlinkOAuth]
  )

  const sessionColumns = useMemo<ColumnDef<AuthSessionRecord>[]>(
    () => [
      {
        accessorKey: 'id',
        header: '会话标识',
        cell: ({ row }) => (
          <div className='flex flex-wrap items-center gap-2'>
            <CopyableText
              value={row.original.id}
              className='font-mono text-xs'
            />
            {row.original.current && (
              <Badge className='bg-emerald-600 text-white hover:bg-emerald-600'>
                当前会话
              </Badge>
            )}
          </div>
        ),
      },
      {
        accessorKey: 'ip',
        header: '登录 IP',
        cell: ({ row }) => (
          <span className='font-mono text-xs'>{row.original.ip ?? '—'}</span>
        ),
      },
      {
        accessorKey: 'user_agent',
        header: '设备 / User-Agent',
        cell: ({ row }) =>
          row.original.user_agent ? (
            <span
              className='block max-w-xs truncate text-xs text-muted-foreground'
              title={row.original.user_agent}
            >
              {row.original.user_agent}
            </span>
          ) : (
            <span className='text-xs text-muted-foreground'>—</span>
          ),
      },
      {
        accessorKey: 'created_at',
        header: '登录时间',
        cell: ({ row }) => formatDateTime(row.original.created_at),
      },
      {
        accessorKey: 'expires_at',
        header: '过期时间',
        cell: ({ row }) => formatDateTime(row.original.expires_at),
      },
      {
        id: 'actions',
        cell: ({ row: { original } }) => (
          <Button
            size='sm'
            variant='outline'
            onClick={() => setRevokingSession(original)}
          >
            {original.current ? '退出当前会话' : '踢出'}
          </Button>
        ),
      },
    ],
    []
  )

  return (
    <PageLayout
      title='账号与安全'
      description='修改个人显示名称与登录密码、管理所有活跃登录会话并查看已绑定的 OAuth 2.0 第三方登录方式。'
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

              <SectionCard title='当前登录会话'>
                <DetailList
                  items={[
                    {
                      label: '会话 ID',
                      value: <CopyableText value={session.id} />,
                    },
                    {
                      label: '访问门户',
                      value:
                        session.audience === 'client'
                          ? '开发者门户'
                          : session.audience,
                    },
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

            {!user.email_verified && (
              <EmailVerificationCard email={user.email} />
            )}

            <SectionCard
              title='修改个人资料与密码'
              description='更新显示名称或修改登录密码；改密时可选择立即吊销其他设备会话。'
            >
              <ProfileSecurityForm
                key={`${user.id}:${user.name}`}
                user={user}
                oauthAccounts={oauth_accounts}
              />
            </SectionCard>

            <SectionCard
              title='活跃登录会话'
              description='查看当前账号名下所有未过期登录会话，发现异常登录可一键踢出。'
            >
              <QueryContent query={sessionsQuery}>
                {({ items }) => (
                  <DataGrid
                    rows={items}
                    columns={sessionColumns}
                    getRowId={(row) => row.id}
                    emptyText='暂无活跃会话记录。'
                  />
                )}
              </QueryContent>
            </SectionCard>

            <SectionCard
              title='已绑定的 OAuth 账号'
              description={
                oauthDisabledOnPlatform && oauth_accounts.length === 0
                  ? '当前平台暂未启用第三方 OAuth 登录。'
                  : !canUnlinkOAuth && oauth_accounts.length === 1
                    ? '当前未设置密码且仅绑定一个第三方登录方式，请先在上方设置登录密码后再解绑。'
                    : '管理当前账号关联的第三方 OAuth 登录方式。'
              }
            >
              {oauthDisabledOnPlatform && oauth_accounts.length === 0 ? (
                <p
                  data-testid='oauth-not-configured-hint'
                  className='text-sm text-[var(--text-muted)]'
                >
                  当前平台暂未启用 GitHub / Google 第三方登录
                </p>
              ) : (
                <DataGrid
                  rows={oauth_accounts}
                  columns={oauthColumns}
                  getRowId={(row) => row.id}
                  emptyText='当前账号暂未绑定 GitHub 或 Google OAuth 登录。'
                />
              )}
            </SectionCard>
          </div>
        )}
      </QueryContent>

      {revokingSession && (
        <ConfirmAction
          title={revokingSession.current ? '退出当前登录会话' : '踢出活跃会话'}
          description={
            revokingSession.current
              ? '确认撤销当前会话并退出登录吗？你需要重新登录才能继续访问控制台。'
              : `确认立即踢出会话 ${revokingSession.id.slice(0, 8)}…（IP: ${revokingSession.ip ?? '未知'}）吗？`
          }
          confirmText={revokingSession.current ? '确认退出' : '确认踢出'}
          destructive
          successText={revokingSession.current ? '已退出登录' : '会话已踢出'}
          refresh={revokingSession.current ? undefined : ['client-sessions']}
          onConfirm={async () => {
            const target = revokingSession
            const result = await authApi.revokeSession(target.id)
            if (target.current) {
              queryClient.clear()
              clearSession()
              resetWorkspace()
              void navigate({ to: '/sign-in' })
            }
            return result
          }}
          onClose={() => setRevokingSession(null)}
        />
      )}
      {unlinkingOAuth && (
        <ConfirmAction
          title='解绑第三方 OAuth 账号'
          description={`确认解绑 ${unlinkingOAuth.provider}（${unlinkingOAuth.email}）吗？解绑后将无法再通过该第三方账号直接登录。`}
          confirmText='确认解绑'
          destructive
          successText='OAuth 账号已解绑'
          refresh={['client-me']}
          onConfirm={() => authApi.unlinkOAuthAccount(unlinkingOAuth.id)}
          onClose={() => setUnlinkingOAuth(null)}
        />
      )}
    </PageLayout>
  )
}
