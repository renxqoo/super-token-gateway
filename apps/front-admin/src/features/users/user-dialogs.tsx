import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { enterpriseApplicationsApi, usersApi } from '@/api'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { toast } from 'sonner'
import { type AdminUser } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'

export function EditUserDialog({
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
      return usersApi.updateUser(user.id, { name: name.trim() })
    },
    onSuccess: () => {
      toast.success('账号信息已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-user-detail'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-[480px]'>
        <DialogHeader>
          <DialogTitle>
            {user.role === 'SUPER_ADMIN' ? '编辑平台管理员' : '编辑登录账号'}
          </DialogTitle>
          <DialogDescription className='font-mono-tabular'>
            {user.email}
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
            <Label htmlFor='eu-name'>名称</Label>
            <Input
              id='eu-name'
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </div>
          {user.role === 'USER' && (
            <div className='token-well px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--text-muted)]'>
              外部客户账号遵循 L2
              隔离规范，不可直接升级为平台管理员；如需新增运营人员，请通过「新建平台管理员」单独创建。
            </div>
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

export function CreatePlatformAdminDialog({
  onClose,
}: {
  onClose: () => void
}) {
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
      <DialogContent className='sm:max-w-[500px]'>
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
              onChange={(event) => setEmail(event.target.value)}
              placeholder='ops@company.com'
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='pa-name'>姓名</Label>
            <Input
              id='pa-name'
              value={name}
              onChange={(event) => setName(event.target.value)}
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
              onChange={(event) => setPassword(event.target.value)}
              spellCheck={false}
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
