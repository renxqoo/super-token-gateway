import { Link } from '@tanstack/react-router'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Skeleton } from '@gateway/console-ui/ui/skeleton'
import { AlertTriangle, Lock } from 'lucide-react'
import { AuthLayout } from './auth-layout'

export function QuickstartLoadingView() {
  return (
    <AuthLayout>
      <div className='space-y-4' role='status' aria-label='加载初始化状态'>
        <Skeleton className='h-6 w-44' />
        <Skeleton className='h-20 w-full' />
        <Skeleton className='h-10 w-32' />
      </div>
    </AuthLayout>
  )
}

export function QuickstartBlockedView({
  noActiveAdmin,
}: {
  noActiveAdmin: boolean
}) {
  return (
    <AuthLayout>
      <div className='space-y-6'>
        <div className='flex items-start gap-3'>
          <div className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand-primary)]'>
            <Lock className='size-4' />
          </div>
          <div className='space-y-1'>
            <h1 className='text-[18px] font-bold tracking-tight text-[var(--text-primary)]'>
              平台已完成初始化
            </h1>
            <p className='text-[13px] text-[var(--text-secondary)]'>
              当前实例已存在平台超级管理员账号，匿名访问快速向导已关闭。请先使用管理员账号登录后再管理渠道或模型。
            </p>
          </div>
        </div>

        {noActiveAdmin && (
          <Alert variant='destructive'>
            <AlertTriangle className='size-4' />
            <AlertTitle>当前无可用的启用中超级管理员</AlertTitle>
            <AlertDescription className='space-y-1 text-xs'>
              <p>
                检测到平台所有超级管理员账号均已停用，无法直接通过 Web
                登录恢复。
              </p>
              <p>
                请在服务端终端执行{' '}
                <code className='font-mono-tabular rounded bg-[var(--bg-surface)] px-1 py-0.5'>
                  console:reset-password
                </code>{' '}
                CLI 命令重新启用管理员并重置密码。
              </p>
            </AlertDescription>
          </Alert>
        )}

        <div className='flex justify-end'>
          <Button asChild>
            <Link to='/sign-in'>前往管理员登录</Link>
          </Button>
        </div>
      </div>
    </AuthLayout>
  )
}
