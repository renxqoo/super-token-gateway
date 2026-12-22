import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { Eye, Pencil, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { UserDetailSheet } from './user-detail-sheet'

function EditUserDialog({
  user,
  isSelf,
  onClose,
}: {
  user: AdminUser
  isSelf: boolean
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState(user.name)
  const [role, setRole] = useState<'USER' | 'SUPER_ADMIN'>(user.role)
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!name.trim()) throw new Error('请填写姓名')
      return opsApi.updateUser(user.id, {
        name: name.trim(),
        ...(isSelf ? {} : { role }),
      })
    },
    onSuccess: () => {
      toast.success('用户信息已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>编辑用户</DialogTitle>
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
          <div className='grid gap-1.5'>
            <Label htmlFor='eu-role'>角色</Label>
            <Select
              value={role}
              disabled={isSelf}
              onValueChange={(value) =>
                setRole(value as 'USER' | 'SUPER_ADMIN')
              }
            >
              <SelectTrigger id='eu-role'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='USER'>普通用户（USER）</SelectItem>
                <SelectItem value='SUPER_ADMIN'>
                  超级管理员（SUPER_ADMIN）
                </SelectItem>
              </SelectContent>
            </Select>
            {isSelf && (
              <p className='text-xs text-muted-foreground'>
                不可降级当前登录的超级管理员账号。
              </p>
            )}
          </div>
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

export function UsersPage() {
  const queryClient = useQueryClient()
  const currentUserId = useAuthStore((state) => state.session?.user.id)
  const [emailQuery, setEmailQuery] = useState('')
  const [inspecting, setInspecting] = useState<AdminUser | null>(null)
  const [editing, setEditing] = useState<AdminUser | null>(null)
  const [toggling, setToggling] = useState<AdminUser | null>(null)

  const usersQuery = useQuery({
    queryKey: ['admin-users', emailQuery.trim()],
    queryFn: () =>
      opsApi.listUsers({
        limit: 100,
        ...(emailQuery.trim() ? { email: emailQuery.trim() } : {}),
      }),
  })

  const toggleMutation = useMutation({
    mutationFn: (user: AdminUser) =>
      opsApi.updateUser(user.id, { disabled: !user.disabled }),
    onSuccess: (_res, user) => {
      toast.success(
        user.disabled
          ? '用户已重新启用'
          : '用户已停用，其活跃会话与个人 API Key 已吊销'
      )
      setToggling(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <PageLayout
      title='用户管理'
      description='检索平台用户、调整超级管理员角色及停用/启用账号。停用用户将立即吊销其活跃会话和个人名下 API Key。'
    >
      <div className='flex flex-wrap items-center gap-3'>
        <Input
          value={emailQuery}
          onChange={(event) => setEmailQuery(event.target.value)}
          placeholder='按邮箱关键词搜索…'
          className='max-w-sm'
        />
      </div>

      <QueryContent query={usersQuery}>
        {({ items }) =>
          items.length === 0 ? (
            <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
              暂无匹配用户。
            </div>
          ) : (
            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>用户 / 邮箱</TableHead>
                    <TableHead>用户 ID</TableHead>
                    <TableHead>角色</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>注册时间</TableHead>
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
                          <StatusBadge domain='userRole' value={user.role} />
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
          )
        }
      </QueryContent>

      {editing && (
        <EditUserDialog
          key={editing.id}
          user={editing}
          isSelf={editing.id === currentUserId}
          onClose={() => setEditing(null)}
        />
      )}

      <UserDetailSheet user={inspecting} onClose={() => setInspecting(null)} />

      <ConfirmDialog
        open={Boolean(toggling)}
        onOpenChange={(open) => !open && setToggling(null)}
        title={toggling?.disabled ? '启用用户账号' : '停用用户账号'}
        desc={
          toggling?.disabled
            ? `确定重新启用用户「${toggling.email}」？`
            : `停用「${toggling?.email ?? ''}」后，将立即吊销其所有活跃会话（Sessions）以及由其创建或个人工作空间名下的全部 API Key。确定继续？`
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
