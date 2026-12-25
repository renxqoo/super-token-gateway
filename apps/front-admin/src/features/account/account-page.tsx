import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { authApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Eye, EyeOff, LogOut, Save, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { PageLayout } from '@/components/page/page-layout'
import { SignOutDialog } from '@/components/sign-out-dialog'

function SecretInput({
  id,
  value,
  onChange,
  placeholder,
  autoComplete,
  toggleLabel,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  placeholder: string
  autoComplete: string
  toggleLabel: string
}) {
  const [visible, setVisible] = useState(false)
  return (
    <div className='relative'>
      <Input
        id={id}
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        spellCheck={false}
        className='pe-10'
      />
      <button
        type='button'
        aria-label={toggleLabel}
        onClick={() => setVisible((prev) => !prev)}
        className='hover-surface-muted absolute inset-e-1.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]'
      >
        {visible ? (
          <EyeOff className='size-4' aria-hidden='true' />
        ) : (
          <Eye className='size-4' aria-hidden='true' />
        )}
      </button>
    </div>
  )
}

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
  const [revokeAllConfirmOpen, setRevokeAllConfirmOpen] = useState(false)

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

  const revokeAllOthersMutation = useMutation({
    mutationFn: async (sessionIds: string[]) => {
      await Promise.all(sessionIds.map((id) => authApi.revokeSession(id)))
      return sessionIds.length
    },
    onSuccess: (count) => {
      toast.success(`已吊销其他 ${count} 个活跃会话`)
      setRevokeAllConfirmOpen(false)
      void queryClient.invalidateQueries({ queryKey: ['admin-auth-sessions'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  if (!session) return null

  const activeSessions = sessionsQuery.data?.items
  const activeSessionCount = activeSessions?.length
  const otherSessions = (activeSessions ?? []).filter((item) => !item.current)

  return (
    <PageLayout
      title='管理员会话与账号安全'
      description='管理个人昵称、登录密码与名下活跃会话；采用 HttpOnly Host-Only Cookie 会话认证。'
      actions={
        <Button
          type='button'
          variant='outline'
          onClick={() => setSigningOut(true)}
          className='border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] font-semibold text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)] hover:opacity-90'
        >
          <LogOut className='size-4' aria-hidden='true' />
          <span>退出登录</span>
        </Button>
      }
    >
      <div className='grid grid-cols-1 items-stretch gap-6 lg:grid-cols-2'>
        <SectionCard
          title='当前登录信息'
          actions={
            <Badge variant='success' className='gap-1.5'>
              <span
                aria-hidden='true'
                className='size-1.5 rounded-full bg-[var(--status-success)]'
              />
              <span>HttpOnly Cookie</span>
            </Badge>
          }
          className='h-full'
        >
          <div className='divide-y divide-[var(--border-subtle)] text-[13px]'>
            <div className='flex items-center justify-between gap-4 py-3 first:pt-0'>
              <span className='shrink-0 text-[var(--text-muted)]'>名称</span>
              <span className='font-semibold text-[var(--text-primary)]'>
                {session.user.name}
              </span>
            </div>
            <div className='flex items-center justify-between gap-4 py-3'>
              <span className='shrink-0 text-[var(--text-muted)]'>邮箱</span>
              <span className='font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]'>
                {session.user.email}
              </span>
            </div>
            <div className='flex items-center justify-between gap-4 py-3'>
              <span className='shrink-0 text-[var(--text-muted)]'>角色</span>
              <Badge
                variant={
                  session.user.role === 'SUPER_ADMIN' ? 'brand' : 'secondary'
                }
                className='font-mono-tabular'
              >
                {session.user.role}
              </Badge>
            </div>
            <div className='flex items-center justify-between gap-4 py-3'>
              <span className='shrink-0 text-[var(--text-muted)]'>
                认证机制
              </span>
              <span className='inline-flex items-center gap-1.5 text-[12.5px] text-[var(--text-secondary)]'>
                <ShieldCheck
                  className='size-3.5 text-[var(--status-success)]'
                  aria-hidden='true'
                />
                Host-Only Secure Cookie
              </span>
            </div>
            <div className='flex items-center justify-between gap-4 py-3'>
              <span className='shrink-0 text-[var(--text-muted)]'>用户 ID</span>
              <CopyableText
                value={session.user.id}
                className='max-w-none text-[var(--text-secondary)]'
              />
            </div>
            <div className='flex items-center justify-between gap-4 py-3'>
              <span className='shrink-0 text-[var(--text-muted)]'>会话 ID</span>
              <CopyableText
                value={session.session.id}
                className='max-w-none text-[var(--text-secondary)]'
              />
            </div>
            <div className='flex items-center justify-between gap-4 py-3 last:pb-0'>
              <span className='shrink-0 text-[var(--text-muted)]'>
                签发 / 过期时间
              </span>
              <span className='font-mono-tabular text-right text-[12px] text-[var(--text-secondary)]'>
                {formatDateTime(session.session.created_at)} ·{' '}
                {formatDateTime(session.session.expires_at)}
              </span>
            </div>
          </div>
        </SectionCard>

        <SectionCard title='修改昵称与密码' className='h-full'>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              setProfileError(null)
              updateMeMutation.mutate()
            }}
            className='flex flex-1 flex-col justify-between gap-4'
          >
            <div className='space-y-4'>
              {profileError && (
                <Alert variant='destructive'>
                  <AlertDescription>{profileError}</AlertDescription>
                </Alert>
              )}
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
                <SecretInput
                  id='acc-cur-pwd'
                  value={currentPassword}
                  onChange={setCurrentPassword}
                  placeholder='输入当前登录密码以验证身份'
                  autoComplete='current-password'
                  toggleLabel='显示或隐藏当前密码'
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='acc-new-pwd'>
                  新密码（至少 8 位，留空不改）
                </Label>
                <SecretInput
                  id='acc-new-pwd'
                  value={newPassword}
                  onChange={setNewPassword}
                  placeholder='留空则仅更新显示名称'
                  autoComplete='new-password'
                  toggleLabel='显示或隐藏新密码'
                />
              </div>
              <div className='token-well flex items-center justify-between gap-3 px-3.5 py-2.5'>
                <div className='space-y-0.5'>
                  <Label
                    htmlFor='acc-revoke-others'
                    className='text-[13px] font-medium text-[var(--text-primary)]'
                  >
                    保存后吊销其他所有活跃会话
                  </Label>
                  <p className='text-[12px] text-[var(--text-muted)]'>
                    仅保留当前浏览器会话，强制其他设备重新登录。
                  </p>
                </div>
                <Switch
                  id='acc-revoke-others'
                  checked={revokeOtherSessions}
                  onCheckedChange={setRevokeOtherSessions}
                />
              </div>
            </div>
            <div className='flex justify-end pt-1'>
              <Button type='submit' disabled={updateMeMutation.isPending}>
                <Save className='size-4' aria-hidden='true' />
                <span>
                  {updateMeMutation.isPending ? '保存中…' : '保存账号变更'}
                </span>
              </Button>
            </div>
          </form>
        </SectionCard>
      </div>

      <section className='token-card overflow-hidden'>
        <div className='flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-6 py-4'>
          <div className='flex items-center gap-2.5'>
            <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
              活跃登录会话
            </h2>
            {activeSessionCount !== undefined && (
              <Badge variant='secondary' className='font-mono-tabular'>
                {activeSessionCount} 个设备
              </Badge>
            )}
          </div>
          <div className='flex flex-wrap items-center gap-3'>
            <span className='hidden text-[12px] text-[var(--text-muted)] sm:inline'>
              Host-Only Secure Cookie 绑定域名校验
            </span>
            {otherSessions.length > 0 && (
              <Button
                type='button'
                size='sm'
                variant='outline'
                onClick={() => setRevokeAllConfirmOpen(true)}
                className='hover-danger-bg border-[var(--status-danger-border)] text-[var(--status-danger)] hover:text-[var(--status-danger)]'
              >
                吊销其他全部会话
              </Button>
            )}
          </div>
        </div>
        <QueryContent query={sessionsQuery}>
          {({ items }) =>
            items.length === 0 ? (
              <div className='p-6'>
                <EmptyState
                  title='暂无活跃会话记录'
                  description='当前账号下没有其他未过期的登录会话。'
                />
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>会话 / 端</TableHead>
                    <TableHead>来源 IP</TableHead>
                    <TableHead>设备 User-Agent & 时间</TableHead>
                    <TableHead className='w-px text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => (
                    <TableRow
                      key={item.id}
                      className={cn(
                        'h-16',
                        item.current && 'bg-[var(--brand-soft)]/50'
                      )}
                    >
                      <TableCell>
                        <div className='flex items-center gap-2'>
                          <CopyableText
                            value={item.id}
                            className='font-semibold text-[var(--text-primary)]'
                          />
                          {item.current && (
                            <Badge variant='success'>当前会话</Badge>
                          )}
                        </div>
                        <div className='mt-0.5 flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]'>
                          <Badge
                            variant='outline'
                            className='font-mono-tabular px-1.5 py-0 text-[11px]'
                          >
                            {item.audience}
                          </Badge>
                          <span>
                            {item.audience === 'admin'
                              ? '管理控制面'
                              : '开发者门户'}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className='font-mono-tabular text-[12.5px] whitespace-nowrap text-[var(--text-primary)]'>
                        {item.ip ?? '—'}
                      </TableCell>
                      <TableCell>
                        <div className='font-mono-tabular max-w-md truncate text-[12px] text-[var(--text-secondary)]'>
                          {item.user_agent ?? '—'}
                        </div>
                        <div className='font-mono-tabular mt-0.5 text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                          签发：{formatDateTime(item.created_at)} · 过期：
                          {formatDateTime(item.expires_at)}
                        </div>
                      </TableCell>
                      <TableCell className='w-px text-right whitespace-nowrap'>
                        {item.current ? (
                          <span className='text-[12px] font-medium text-[var(--text-muted)]'>
                            当前设备
                          </span>
                        ) : (
                          <Button
                            type='button'
                            size='sm'
                            variant='ghost'
                            disabled={revokingId === item.id}
                            onClick={() =>
                              revokeSessionMutation.mutate(item.id)
                            }
                            className='hover-danger-bg text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                          >
                            <Trash2 className='size-3.5' aria-hidden='true' />
                            <span>
                              {revokingId === item.id ? '踢出中…' : '踢出会话'}
                            </span>
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )
          }
        </QueryContent>
      </section>

      <ConfirmDialog
        open={revokeAllConfirmOpen}
        onOpenChange={setRevokeAllConfirmOpen}
        title='吊销其他全部活跃会话'
        desc={`确认踢出除当前设备外的全部 ${otherSessions.length} 个活跃会话？被踢出设备需重新登录。`}
        cancelBtnText='取消'
        confirmText='确认全部吊销'
        destructive
        isLoading={revokeAllOthersMutation.isPending}
        handleConfirm={() =>
          revokeAllOthersMutation.mutate(otherSessions.map((s) => s.id))
        }
      />

      <SignOutDialog open={signingOut} onOpenChange={setSigningOut} />
    </PageLayout>
  )
}
