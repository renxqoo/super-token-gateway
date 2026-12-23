import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { authApi } from '@/api'
import { LogOut, Save, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { SignOutDialog } from '@/components/sign-out-dialog'

export function AccountPage() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const session = useAuthStore((state) => state.session)
  const setSession = useAuthStore((state) => state.setSession)
  const clearSession = useAuthStore((state) => state.clear)

  const [signingOut, setSigningOut] = useState(false)
  const [name, setName] = useState(session?.user.name ?? '')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(false)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)

  const sessionsQuery = useQuery({
    queryKey: ['admin-auth-sessions'],
    queryFn: () => authApi.listSessions(),
    enabled: Boolean(session),
  })

  const updateMeMutation = useMutation({
    mutationFn: () => {
      const trimmedName = name.trim()
      const nameChanged = Boolean(session && trimmedName !== session.user.name)
      const wantsPassword = newPassword.length > 0
      if (!nameChanged && !wantsPassword) {
        throw new Error('请修改昵称或填写新密码后再保存')
      }
      if (trimmedName.length === 0) {
        throw new Error('管理员名称不能为空')
      }
      if (wantsPassword) {
        if (newPassword.length < 8 || newPassword.length > 128) {
          throw new Error('新密码长度须在 8–128 个字符之间')
        }
        if (!currentPassword) {
          throw new Error('修改密码时请填写当前密码')
        }
      }
      return authApi.updateMe({
        ...(nameChanged ? { name: trimmedName } : {}),
        ...(wantsPassword
          ? {
              current_password: currentPassword,
              new_password: newPassword,
            }
          : {}),
        revoke_other_sessions: revokeOtherSessions,
      })
    },
    onSuccess: ({ data }) => {
      setSession({ user: data.user, session: data.session })
      setName(data.user.name)
      setCurrentPassword('')
      setNewPassword('')
      setRevokeOtherSessions(false)
      setProfileError(null)
      const revokedHint =
        data.revoked_other_sessions > 0
          ? `，并已踢出其他 ${data.revoked_other_sessions} 个会话`
          : ''
      toast.success(
        `${data.password_updated ? '密码与账号信息已更新' : '账号信息已更新'}${revokedHint}`
      )
      void queryClient.invalidateQueries({ queryKey: ['admin-auth-sessions'] })
    },
    onError: (err) => setProfileError(describeError(err).message),
  })

  const revokeSessionMutation = useMutation({
    mutationFn: (sessionId: string) => authApi.revokeSession(sessionId),
    onMutate: (sessionId) => setRevokingId(sessionId),
    onSuccess: ({ data }) => {
      if (session && data.session_id === session.session.id) {
        clearSession()
        toast.info('当前会话已注销，请重新登录')
        void navigate({ to: '/sign-in' })
        return
      }
      toast.success('已踢出指定活跃会话')
      void queryClient.invalidateQueries({ queryKey: ['admin-auth-sessions'] })
    },
    onError: (err) => toast.error(describeError(err).message),
    onSettled: () => setRevokingId(null),
  })

  if (!session) return null

  return (
    <PageLayout
      title='管理员会话与账号安全'
      description='管理个人昵称、登录密码与名下所有活跃登录会话；当前后台采用 HttpOnly Host-Only Cookie 会话认证。'
      actions={
        <Button variant='destructive' onClick={() => setSigningOut(true)}>
          <LogOut className='size-4' /> 退出登录
        </Button>
      }
    >
      <SectionCard title='当前登录信息'>
        <DetailList
          items={[
            { label: '名称', value: session.user.name },
            { label: '邮箱', value: session.user.email },
            {
              label: '角色',
              value: (
                <StatusBadge domain='userRole' value={session.user.role} />
              ),
            },
            {
              label: '用户 ID',
              value: <CopyableText value={session.user.id} />,
            },
            {
              label: '会话 ID',
              value: <CopyableText value={session.session.id} />,
            },
            {
              label: '会话签发时间',
              value: formatDateTime(session.session.created_at, true),
            },
            {
              label: '会话过期时间',
              value: formatDateTime(session.session.expires_at, true),
            },
          ]}
        />
      </SectionCard>

      <SectionCard
        title='修改昵称与密码'
        description='修改登录密码需验证当前密码，并可选择同时吊销其他设备上的活跃会话。'
      >
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setProfileError(null)
            updateMeMutation.mutate()
          }}
          className='space-y-4'
        >
          {profileError && (
            <Alert variant='destructive'>
              <AlertDescription>{profileError}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-4 sm:grid-cols-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='acc-name'>显示名称</Label>
              <Input
                id='acc-name'
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='acc-cur-pwd'>当前密码（改密必填）</Label>
              <Input
                id='acc-cur-pwd'
                type='password'
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                autoComplete='current-password'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='acc-new-pwd'>新密码（至少 8 位，留空不改）</Label>
              <Input
                id='acc-new-pwd'
                type='password'
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                autoComplete='new-password'
              />
            </div>
          </div>
          <div className='flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-2.5'>
            <div className='space-y-0.5'>
              <Label htmlFor='acc-revoke-others'>
                保存后吊销其他所有活跃会话（revoke_other_sessions）
              </Label>
              <p className='text-xs text-muted-foreground'>
                仅保留当前浏览器会话，强制其他设备重新登录。
              </p>
            </div>
            <Switch
              id='acc-revoke-others'
              checked={revokeOtherSessions}
              onCheckedChange={setRevokeOtherSessions}
            />
          </div>
          <div className='flex justify-end'>
            <Button type='submit' disabled={updateMeMutation.isPending}>
              <Save className='size-4' />
              {updateMeMutation.isPending ? '保存中…' : '保存账号变更'}
            </Button>
          </div>
        </form>
      </SectionCard>

      <SectionCard
        title='活跃登录会话'
        description='查看名下所有未过期的登录会话（含来源 IP、User-Agent 与有效期），支持逐条踢出。'
      >
        <QueryContent query={sessionsQuery}>
          {({ items }) =>
            items.length === 0 ? (
              <div className='rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground'>
                暂无活跃会话记录。
              </div>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>会话 / 端</TableHead>
                      <TableHead>来源 IP</TableHead>
                      <TableHead>User-Agent</TableHead>
                      <TableHead>签发 / 过期时间</TableHead>
                      <TableHead className='text-right'>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell className='space-y-1'>
                          <div className='flex items-center gap-1.5'>
                            <Badge
                              variant='outline'
                              className='font-mono text-xs'
                            >
                              {item.audience}
                            </Badge>
                            {item.current && (
                              <Badge variant='secondary'>当前会话</Badge>
                            )}
                          </div>
                          <CopyableText value={item.id} />
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          {item.ip ?? '—'}
                        </TableCell>
                        <TableCell className='max-w-xs truncate text-xs text-muted-foreground'>
                          {item.user_agent ?? '—'}
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          <div>签发：{formatDateTime(item.created_at)}</div>
                          <div>过期：{formatDateTime(item.expires_at)}</div>
                        </TableCell>
                        <TableCell className='text-right'>
                          <Button
                            type='button'
                            size='sm'
                            variant='outline'
                            disabled={revokingId === item.id}
                            onClick={() =>
                              revokeSessionMutation.mutate(item.id)
                            }
                          >
                            <Trash2 className='size-3.5 text-destructive' />
                            {revokingId === item.id ? '踢出中…' : '踢出会话'}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )
          }
        </QueryContent>
      </SectionCard>

      <SignOutDialog open={signingOut} onOpenChange={setSigningOut} />
    </PageLayout>
  )
}
