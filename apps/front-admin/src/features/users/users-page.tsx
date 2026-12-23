import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { enterpriseApplicationsApi, opsApi } from '@/api'
import { Eye, Pencil, Plus, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { type KeysetCursor } from '@/api/shared'
import { useAuthStore, type AdminUser } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { UserDetailSheet } from './user-detail-sheet'

function EditUserDialog({
  user,
  onClose,
}: {
  user: AdminUser
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState(user.name)
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!name.trim()) throw new Error('请填写姓名')
      return opsApi.updateUser(user.id, { name: name.trim() })
    },
    onSuccess: () => {
      toast.success('账号信息已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>
            {user.role === 'SUPER_ADMIN' ? '编辑平台管理员' : '编辑登录账号'}
          </DialogTitle>
          <DialogDescription>{user.email}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='eu-name'>名称</Label>
            <Input
              id='eu-name'
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </div>
          {user.role === 'USER' && (
            <p className='text-xs text-muted-foreground'>
              外部登录账号遵循 L2
              隔离规范，不可直接升级为平台管理员；如需新增运营人员，请在「平台管理员」标签页单独创建。
            </p>
          )}
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function CreatePlatformAdminDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!email.trim()) throw new Error('请填写管理员邮箱')
      if (!name.trim()) throw new Error('请填写管理员姓名')
      if (password.length < 8) throw new Error('初始密码至少 8 位')
      return enterpriseApplicationsApi.createPlatformAdmin({
        email: email.trim(),
        name: name.trim(),
        password,
      })
    },
    onSuccess: (res) => {
      toast.success(`已创建平台管理员 ${res.data.user.email}`)
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>新建平台管理员</DialogTitle>
          <DialogDescription>
            纯运营身份，仅用于登录管理后台，不会自动创建外部客户空间或钱包。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='pa-email'>管理员邮箱</Label>
            <Input
              id='pa-email'
              type='email'
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder='ops@company.com'
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='pa-name'>姓名</Label>
            <Input
              id='pa-name'
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder='运营负责人'
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='pa-pass'>初始密码（至少 8 位）</Label>
            <Input
              id='pa-pass'
              type='password'
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '创建中…' : '创建平台管理员'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function UsersPage() {
  const queryClient = useQueryClient()
  const currentUserId = useAuthStore((state) => state.session?.user.id)
  const [roleTab, setRoleTab] = useState<'USER' | 'SUPER_ADMIN'>('USER')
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
      opsApi.listUsers({
        limit: 100,
        role: roleTab,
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
      opsApi.updateUser(user.id, { disabled: !user.disabled }),
    onSuccess: (_res, user) => {
      toast.success(
        user.disabled
          ? '账号已重新启用'
          : '账号已停用，其活跃会话与个人 API Key 已吊销'
      )
      setToggling(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <PageLayout
      title='账号与管理员'
      description='按 L2 隔离原则分离管理「外部客户登录账号」与「平台管理员」，避免内外部特权混用。'
      actions={
        roleTab === 'SUPER_ADMIN' ? (
          <Button onClick={() => setCreatingAdmin(true)}>
            <Plus className='size-4' /> 新建平台管理员
          </Button>
        ) : null
      }
    >
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <Tabs
          value={roleTab}
          onValueChange={(value) => {
            setRoleTab(value as 'USER' | 'SUPER_ADMIN')
            setCursorStack([null])
          }}
        >
          <TabsList className='h-auto flex-wrap'>
            <TabsTrigger value='USER'>外部登录账号</TabsTrigger>
            <TabsTrigger value='SUPER_ADMIN'>平台管理员</TabsTrigger>
          </TabsList>
        </Tabs>

        <Input
          value={emailQuery}
          onChange={(event) => {
            setEmailQuery(event.target.value)
            setCursorStack([null])
          }}
          placeholder='按邮箱关键词搜索…'
          className='max-w-xs'
        />
      </div>

      <QueryContent query={usersQuery}>
        {({ items, next_cursor, total }) => (
          <div className='space-y-3'>
            {items.length === 0 ? (
              <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                暂无匹配账号。
              </div>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>账号 / 邮箱</TableHead>
                      <TableHead>用户 ID</TableHead>
                      <TableHead>
                        {roleTab === 'USER' ? '关联客户账户' : '角色'}
                      </TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>创建时间</TableHead>
                      <TableHead className='text-right'>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((user) => {
                      const isSelf = user.id === currentUserId
                      return (
                        <TableRow key={user.id}>
                          <TableCell>
                            <div className='font-medium'>
                              {user.name || '—'}
                              {isSelf && (
                                <span className='ms-1.5 text-xs text-muted-foreground'>
                                  （当前账号）
                                </span>
                              )}
                            </div>
                            <div className='text-xs text-muted-foreground'>
                              {user.email}
                            </div>
                          </TableCell>
                          <TableCell>
                            <CopyableText value={user.id} />
                          </TableCell>
                          <TableCell>
                            {roleTab === 'USER' ? (
                              <span className='text-xs text-muted-foreground tabular-nums'>
                                拥有 {user.owned_org_count ?? 0} · 所属{' '}
                                {user.member_org_count ?? 0}
                              </span>
                            ) : (
                              <StatusBadge
                                domain='userRole'
                                value={user.role}
                              />
                            )}
                          </TableCell>
                          <TableCell>
                            <StatusBadge
                              domain='disabled'
                              value={user.disabled}
                            />
                          </TableCell>
                          <TableCell className='text-xs text-muted-foreground'>
                            {formatDateTime(user.created_at)}
                          </TableCell>
                          <TableCell className='text-right'>
                            <div className='inline-flex items-center gap-1'>
                              <Button
                                type='button'
                                size='sm'
                                variant='outline'
                                onClick={() => setInspecting(user)}
                              >
                                <Eye className='size-3.5' /> 详情
                              </Button>
                              <Button
                                type='button'
                                size='icon'
                                variant='ghost'
                                aria-label={`编辑用户 ${user.email}`}
                                onClick={() => setEditing(user)}
                              >
                                <Pencil className='size-4' />
                              </Button>
                              <Button
                                type='button'
                                size='sm'
                                variant={
                                  user.disabled ? 'outline' : 'destructive'
                                }
                                disabled={isSelf}
                                onClick={() => setToggling(user)}
                              >
                                <ShieldAlert className='size-3.5' />
                                {user.disabled ? '启用' : '停用'}
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            )}

            <div className='flex items-center justify-between'>
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={cursorStack.length <= 1}
                onClick={() =>
                  setCursorStack((prev) =>
                    prev.length > 1 ? prev.slice(0, -1) : prev
                  )
                }
              >
                上一页
              </Button>
              {total !== undefined && (
                <span className='text-xs text-muted-foreground tabular-nums'>
                  共 {total} 条
                </span>
              )}
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={!next_cursor}
                onClick={() => {
                  if (next_cursor) {
                    setCursorStack((prev) => [...prev, next_cursor])
                  }
                }}
              >
                下一页
              </Button>
            </div>
          </div>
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
