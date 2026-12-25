import { useMutation, useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { KeyRound, Link2, Mail } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminUser } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { StatusBadge } from '@/components/display/status-badge'

function OAuthProviderIcon({ provider }: { provider: string }) {
  if (provider === 'github') {
    return (
      <svg
        aria-hidden='true'
        className='size-3.5 shrink-0'
        viewBox='0 0 24 24'
        fill='currentColor'
      >
        <path d='M12 0C5.37 0 0 5.37 0 12c0 5.3 3.44 9.8 8.21 11.39.6.11.82-.26.82-.58v-2.03c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.75.08-.73.08-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5 1 .11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.63-5.48 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.22.69.83.58C20.56 21.8 24 17.3 24 12c0-6.63-5.37-12-12-12z' />
      </svg>
    )
  }
  if (provider === 'google') {
    return (
      <svg
        aria-hidden='true'
        className='size-3.5 shrink-0'
        viewBox='0 0 24 24'
        fill='none'
        stroke='currentColor'
        strokeWidth='2'
        strokeLinecap='round'
        strokeLinejoin='round'
      >
        <circle cx='12' cy='12' r='9' />
        <path d='M12 8v8M8 12h8' />
      </svg>
    )
  }
  return (
    <Link2
      className='size-3.5 shrink-0 text-[var(--text-muted)]'
      aria-hidden='true'
    />
  )
}

function getInitials(name: string | null | undefined, email: string): string {
  const trimmed = name?.trim()
  if (trimmed) return trimmed.slice(0, 1).toUpperCase()
  return email.slice(0, 1).toUpperCase()
}

function roleBadgeVariant(role: 'OWNER' | 'ADMIN' | 'MEMBER') {
  if (role === 'OWNER') return 'brand' as const
  if (role === 'ADMIN') return 'info' as const
  return 'secondary' as const
}

export function UserDetailSheet({
  user,
  onClose,
}: {
  user: AdminUser | null
  onClose: () => void
}) {
  const detailQuery = useQuery({
    queryKey: ['admin-user-detail', user?.id],
    queryFn: () => opsApi.getUserDetail(user!.id),
    enabled: Boolean(user),
  })

  const resetMutation = useMutation({
    mutationFn: () => opsApi.triggerUserPasswordReset(user!.id),
    onSuccess: ({ data }) => {
      toast.success(
        `已为 ${data.email} 入队重置密码邮件（任务 ${data.mail_job_id.slice(0, 8)}…）`
      )
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <DetailSheet
      open={Boolean(user)}
      onClose={onClose}
      size='sm'
      title='用户详情与安全操作'
      description='核查账号身份、组织归属、OAuth 绑定与凭据安全操作'
    >
      {user && (
        <QueryContent query={detailQuery}>
          {(detail) => (
            <div className='space-y-6'>
              <div className='flex items-center gap-4'>
                <div className='flex size-12 shrink-0 items-center justify-center rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[16px] font-bold text-[var(--brand-on-soft)]'>
                  {getInitials(detail.user.name, detail.user.email)}
                </div>
                <div className='min-w-0 flex-1'>
                  <div className='flex flex-wrap items-center gap-2'>
                    <span className='text-[16px] font-bold text-[var(--text-primary)]'>
                      {detail.user.name || '未命名用户'}
                    </span>
                    <Badge
                      variant={
                        detail.user.role === 'SUPER_ADMIN'
                          ? 'brand'
                          : 'secondary'
                      }
                      className='font-mono-tabular'
                    >
                      {detail.user.role}
                    </Badge>
                    <StatusBadge
                      domain='disabled'
                      value={detail.user.disabled}
                      dot
                    />
                  </div>
                  <div className='font-mono-tabular mt-0.5 truncate text-[12.5px] text-[var(--text-muted)]'>
                    {detail.user.email}
                  </div>
                </div>
              </div>

              <div className='token-well flex flex-col gap-2.5 p-4'>
                <div className='flex flex-wrap items-center justify-between gap-3'>
                  <span className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
                    账号凭据安全操作
                  </span>
                  <Button
                    type='button'
                    size='sm'
                    disabled={detail.user.disabled || resetMutation.isPending}
                    onClick={() => resetMutation.mutate()}
                  >
                    <Mail className='size-3.5' aria-hidden='true' />
                    <span>
                      {resetMutation.isPending ? '发送中…' : '代发重置密码邮件'}
                    </span>
                  </Button>
                </div>
                <p className='text-[12px] leading-relaxed text-[var(--text-muted)]'>
                  投递 30
                  分钟有效重置邮件，不返回明文令牌；操作将记录至管理审计日志。
                </p>
              </div>

              <div className='token-card divide-y divide-[var(--border-subtle)] text-[13px]'>
                <div className='flex items-center justify-between gap-4 px-4 py-3'>
                  <span className='shrink-0 text-[var(--text-muted)]'>
                    用户 ID
                  </span>
                  <CopyableText value={detail.user.id} className='max-w-none' />
                </div>
                <div className='flex items-center justify-between gap-4 px-4 py-3'>
                  <span className='shrink-0 text-[var(--text-muted)]'>
                    邮箱验证
                  </span>
                  <Badge
                    variant={detail.user.email_verified ? 'success' : 'outline'}
                  >
                    {detail.user.email_verified ? '已验证' : '未验证'}
                  </Badge>
                </div>
                <div className='flex items-center justify-between gap-4 px-4 py-3'>
                  <span className='shrink-0 text-[var(--text-muted)]'>
                    密码状态
                  </span>
                  <span className='inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]'>
                    <KeyRound
                      className='size-3.5 text-[var(--text-muted)]'
                      aria-hidden='true'
                    />
                    {detail.has_password ? (
                      '已设置密码'
                    ) : detail.oauth_accounts.length > 0 ? (
                      '仅 OAuth 登录'
                    ) : (
                      <Badge variant='warning'>未设置密码（待激活）</Badge>
                    )}
                  </span>
                </div>
                <div className='flex items-center justify-between gap-4 px-4 py-3'>
                  <span className='shrink-0 text-[var(--text-muted)]'>
                    活跃会话数
                  </span>
                  <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                    {detail.active_sessions_count}
                  </span>
                </div>
              </div>

              <div className='space-y-2.5'>
                <div className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
                  所属组织 ({detail.memberships.length})
                </div>
                {detail.memberships.length === 0 ? (
                  <div className='rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4 text-center text-[12px] text-[var(--text-muted)]'>
                    暂未加入任何组织。
                  </div>
                ) : (
                  <div className='token-card divide-y divide-[var(--border-subtle)] overflow-hidden'>
                    {detail.memberships.map((m) => (
                      <div
                        key={m.organization_id}
                        className='flex items-center justify-between gap-3 px-4 py-3'
                      >
                        <div className='min-w-0'>
                          <div className='flex flex-wrap items-center gap-2'>
                            <span className='truncate text-[13px] font-semibold text-[var(--text-primary)]'>
                              {m.organization_name}
                            </span>
                            <Badge
                              variant={roleBadgeVariant(m.role)}
                              className='font-mono-tabular px-1.5 py-0 text-[11px]'
                            >
                              {m.role}
                            </Badge>
                          </div>
                          <div className='font-mono-tabular mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                            {m.organization_slug} · 加入于{' '}
                            {formatDateTime(m.joined_at)}
                          </div>
                        </div>
                        <StatusBadge
                          domain='currency'
                          value={m.settlement_currency}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className='space-y-2.5'>
                <div className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
                  绑定 OAuth ({detail.oauth_accounts.length})
                </div>
                {detail.oauth_accounts.length === 0 ? (
                  <div className='rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4 text-center text-[12px] text-[var(--text-muted)]'>
                    未绑定第三方 OAuth 账号。
                  </div>
                ) : (
                  <div className='flex flex-wrap gap-2'>
                    {detail.oauth_accounts.map((item) => (
                      <div
                        key={item.id}
                        className='inline-flex h-8 items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 text-[12px] text-[var(--text-secondary)]'
                      >
                        <OAuthProviderIcon provider={item.provider} />
                        <span className='font-mono-tabular'>
                          {item.provider === 'github'
                            ? 'GitHub'
                            : item.provider === 'google'
                              ? 'Google'
                              : item.provider}
                          : {item.email}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </QueryContent>
      )}
    </DetailSheet>
  )
}
