import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { usersApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@gateway/console-ui/ui/tabs'
import { Pencil, Plus, Search, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { type KeysetCursor } from '@/api/shared'
import { useAuthStore, type AdminUser } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { UserDetailSheet } from './user-detail-sheet'
import { CreatePlatformAdminDialog, EditUserDialog } from './user-dialogs'

type RoleFilter = 'ALL' | 'USER' | 'SUPER_ADMIN'

export function UsersPage() {
  const queryClient = useQueryClient()
  const currentUserId = useAuthStore((state) => state.session?.user.id)
  const [roleTab, setRoleTab] = useState<RoleFilter>('USER')
  const [emailQuery, setEmailQuery] = useState('')
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const [creatingAdmin, setCreatingAdmin] = useState(false)
  const [inspecting, setInspecting] = useState<AdminUser | null>(null)
  const [editing, setEditing] = useState<AdminUser | null>(null)
  const [toggling, setToggling] = useState<AdminUser | null>(null)

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null

  const usersQuery = useQuery({
    queryKey: ['admin-users', roleTab, emailQuery.trim(), currentCursor],
    queryFn: () =>
      usersApi.listUsers({
        limit: 100,
        ...(roleTab !== 'ALL' ? { role: roleTab } : {}),
        ...(emailQuery.trim() ? { email: emailQuery.trim() } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  const toggleMutation = useMutation({
    mutationFn: (user: AdminUser) =>
      usersApi.updateUser(user.id, { disabled: !user.disabled }),
    onSuccess: (_res, user) => {
      toast.success(
        user.disabled
          ? '账号已重新启用'
          : '账号已停用，其活跃会话与个人 API Key 已吊销'
      )
      setToggling(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-user-detail'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <PageLayout
      title='账号与管理员'
      description='按 L2 隔离原则分离管理外部客户账号与平台管理员，支持安全详情核查、代发重置密码邮件与启停管控。'
      actions={
        <Button onClick={() => setCreatingAdmin(true)}>
          <Plus className='size-4' aria-hidden='true' />
          <span>新建平台管理员</span>
        </Button>
      }
    >
      <div className='space-y-4'>
        <Tabs
          value={roleTab}
          onValueChange={(value) => {
            setRoleTab(value as RoleFilter)
            setCursorStack([null])
          }}
        >
          <TabsList variant='underline'>
            <TabsTrigger value='USER'>外部客户账号</TabsTrigger>
            <TabsTrigger value='SUPER_ADMIN'>平台管理员</TabsTrigger>
            <TabsTrigger value='ALL'>全部账号</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className='flex flex-wrap items-center justify-between gap-4'>
          <div className='relative w-full sm:w-80'>
            <Search
              className='pointer-events-none absolute inset-s-3 top-1/2 size-4 -translate-y-1/2 text-[var(--text-muted)]'
              aria-hidden='true'
            />
            <Input
              value={emailQuery}
              onChange={(event) => {
                setEmailQuery(event.target.value)
                setCursorStack([null])
              }}
              placeholder='按邮箱关键词搜索…'
              aria-label='按邮箱关键词搜索'
              className='ps-9'
            />
          </div>
          {usersQuery.data?.total !== undefined && (
            <span className='font-mono-tabular text-[12.5px] font-medium text-[var(--text-secondary)]'>
              共 {usersQuery.data.total.toLocaleString()} 条
            </span>
          )}
        </div>
      </div>

      <QueryContent query={usersQuery}>
        {({ items, next_cursor, total }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无匹配账号'
            emptyDescription='尝试切换账号分组标签或清空邮箱搜索关键词。'
            total={total}
            hasPrev={cursorStack.length > 1}
            hasNext={Boolean(next_cursor)}
            onPrev={() =>
              setCursorStack((prev) =>
                prev.length > 1 ? prev.slice(0, -1) : prev
              )
            }
            onNext={() => {
              if (next_cursor) {
                setCursorStack((prev) => [...prev, next_cursor])
              }
            }}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>用户 / 邮箱</TableHead>
                  <TableHead>角色</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>注册时间</TableHead>
                  <TableHead className='w-px text-right'>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((user) => {
                  const isSelf = user.id === currentUserId
                  const isSelected = inspecting?.id === user.id
                  return (
                    <TableRow
                      key={user.id}
                      data-state={isSelected ? 'selected' : undefined}
                      className='h-16'
                    >
                      <TableCell>
                        <div className='flex flex-wrap items-center gap-2'>
                          <span className='font-semibold text-[var(--text-primary)]'>
                            {user.name || '—'}
                          </span>
                          {isSelf && <Badge variant='success'>当前账号</Badge>}
                        </div>
                        <div className='font-mono-tabular mt-0.5 text-[12px] text-[var(--text-muted)]'>
                          {user.email}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className='flex flex-col items-start gap-1'>
                          <Badge
                            variant={
                              user.role === 'SUPER_ADMIN'
                                ? 'brand'
                                : 'secondary'
                            }
                            className='font-mono-tabular'
                          >
                            {user.role}
                          </Badge>
                          {user.role === 'USER' &&
                            (user.owned_org_count !== undefined ||
                              user.member_org_count !== undefined) && (
                              <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                                拥有 {user.owned_org_count ?? 0} · 所属{' '}
                                {user.member_org_count ?? 0}
                              </span>
                            )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          domain='disabled'
                          value={user.disabled}
                          dot
                        />
                      </TableCell>
                      <TableCell className='font-mono-tabular text-[12.5px] whitespace-nowrap text-[var(--text-secondary)]'>
                        {formatDateTime(user.created_at)}
                      </TableCell>
                      <TableCell className='w-px text-right whitespace-nowrap'>
                        <div className='inline-flex items-center justify-end gap-1.5'>
                          <Button
                            type='button'
                            size='sm'
                            variant={isSelected ? 'soft' : 'ghost'}
                            onClick={() => setInspecting(user)}
                          >
                            详情
                          </Button>
                          <Button
                            type='button'
                            size='sm'
                            variant='ghost'
                            aria-label={`编辑用户 ${user.email}`}
                            onClick={() => setEditing(user)}
                          >
                            <Pencil className='size-3.5' aria-hidden='true' />
                            <span>编辑</span>
                          </Button>
                          {isSelf ? (
                            <Button
                              type='button'
                              size='sm'
                              variant='secondary'
                              disabled
                              aria-label='当前登录账号不可停用'
                              title='当前登录账号不可停用'
                              className='cursor-not-allowed text-[var(--text-muted)]'
                            >
                              不可停用
                            </Button>
                          ) : (
                            <Button
                              type='button'
                              size='sm'
                              variant='ghost'
                              onClick={() => setToggling(user)}
                              className={cn(
                                user.disabled
                                  ? 'hover-success-bg text-[var(--status-success)] hover:text-[var(--status-success)]'
                                  : 'hover-danger-bg text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                              )}
                            >
                              <ShieldAlert
                                className='size-3.5'
                                aria-hidden='true'
                              />
                              <span>{user.disabled ? '启用' : '停用'}</span>
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </DataTableCard>
        )}
      </QueryContent>

      {creatingAdmin && (
        <CreatePlatformAdminDialog onClose={() => setCreatingAdmin(false)} />
      )}

      {editing && (
        <EditUserDialog
          key={editing.id}
          user={editing}
          onClose={() => setEditing(null)}
        />
      )}

      <UserDetailSheet user={inspecting} onClose={() => setInspecting(null)} />

      <ConfirmDialog
        open={Boolean(toggling)}
        onOpenChange={(open) => !open && setToggling(null)}
        title={toggling?.disabled ? '启用账号' : '停用账号'}
        desc={
          toggling?.disabled
            ? `确定重新启用账号「${toggling.email}」？`
            : `停用「${toggling?.email ?? ''}」后，将立即吊销其所有活跃会话（Sessions）以及由其创建或个人账户名下的全部 API Key。确定继续？`
        }
        cancelBtnText='取消'
        confirmText={toggling?.disabled ? '确认启用' : '确认停用并吊销'}
        destructive={!toggling?.disabled}
        isLoading={toggleMutation.isPending}
        handleConfirm={() => toggling && toggleMutation.mutate(toggling)}
      />
    </PageLayout>
  )
}
