import { useMutation, useQuery } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { KeyRound } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminUser } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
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
import { QueryContent } from '@/components/page/query-content'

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
    <Sheet open={Boolean(user)} onOpenChange={(next) => !next && onClose()}>
      <SheetContent className='w-full overflow-y-auto sm:max-w-xl'>
        <SheetHeader>
          <SheetTitle>用户详情与安全操作</SheetTitle>
          <SheetDescription>{user?.email ?? ''}</SheetDescription>
        </SheetHeader>
        {user && (
          <div className='mt-4 space-y-5 px-4 pb-6'>
            <QueryContent query={detailQuery}>
              {(detail) => (
                <div className='space-y-5'>
                  <div className='flex flex-wrap items-center justify-between gap-2 rounded-md border p-3'>
                    <div className='text-xs text-muted-foreground'>
                      代发重置密码邮件将入队 PASSWORD_RESET 邮件任务，30
                      分钟内有效且不回传明文令牌。
                    </div>
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      disabled={detail.user.disabled || resetMutation.isPending}
                      onClick={() => resetMutation.mutate()}
                    >
                      <KeyRound className='size-3.5' />
                      {resetMutation.isPending ? '发送中…' : '代发重置密码邮件'}
                    </Button>
                  </div>

                  <DetailList
                    items={[
                      {
                        label: '用户 ID',
                        value: <CopyableText value={detail.user.id} />,
                      },
                      {
                        label: '邮箱验证',
                        value: (
                          <Badge
                            variant={
                              detail.user.email_verified
                                ? 'secondary'
                                : 'outline'
                            }
                          >
                            {detail.user.email_verified ? '已验证' : '未验证'}
                          </Badge>
                        ),
                      },
                      {
                        label: '密码状态',
                        value: detail.has_password
                          ? '已设置密码'
                          : '仅 OAuth 登录',
                      },
                      {
                        label: '活跃会话数',
                        value: String(detail.active_sessions_count),
                      },
                      {
                        label: '角色 / 状态',
                        value: (
                          <span className='inline-flex items-center gap-1.5'>
                            <StatusBadge
                              domain='userRole'
                              value={detail.user.role}
                            />
                            <StatusBadge
                              domain='disabled'
                              value={detail.user.disabled}
                            />
                          </span>
                        ),
                      },
                    ]}
                  />

                  <div className='space-y-2'>
                    <h4 className='text-sm font-medium'>
                      所属组织（{detail.memberships.length}）
                    </h4>
                    {detail.memberships.length === 0 ? (
                      <p className='rounded-md border border-dashed p-3 text-xs text-muted-foreground'>
                        暂未加入任何组织。
                      </p>
                    ) : (
                      <div className='overflow-x-auto rounded-md border'>
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>组织</TableHead>
                              <TableHead>角色</TableHead>
                              <TableHead>币种</TableHead>
                              <TableHead>加入时间</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {detail.memberships.map((m) => (
                              <TableRow key={m.organization_id}>
                                <TableCell className='text-xs'>
                                  <div className='font-medium'>
                                    {m.organization_name}
                                  </div>
                                  <div className='font-mono text-muted-foreground'>
                                    {m.organization_slug}
                                  </div>
                                </TableCell>
                                <TableCell className='text-xs'>
                                  <Badge variant='outline'>{m.role}</Badge>
                                </TableCell>
                                <TableCell className='font-mono text-xs'>
                                  {m.settlement_currency}
                                </TableCell>
                                <TableCell className='text-xs text-muted-foreground'>
                                  {formatDateTime(m.joined_at)}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </div>

                  <div className='space-y-2'>
                    <h4 className='text-sm font-medium'>
                      绑定 OAuth（{detail.oauth_accounts.length}）
                    </h4>
                    {detail.oauth_accounts.length === 0 ? (
                      <p className='rounded-md border border-dashed p-3 text-xs text-muted-foreground'>
                        未绑定第三方 OAuth 账号。
                      </p>
                    ) : (
                      <div className='flex flex-wrap gap-2'>
                        {detail.oauth_accounts.map((item) => (
                          <Badge
                            key={item.id}
                            variant='secondary'
                            className='font-mono text-xs'
                          >
                            {item.provider}: {item.email}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </QueryContent>
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
