import { useState } from 'react'
import { z } from 'zod'
import { Link } from '@tanstack/react-router'
import { authApi } from '@/api'
import { Logo } from '@gateway/console-ui/chrome/logo'
import { ThemeSwitch } from '@gateway/console-ui/chrome/theme-switch'
import { ApiForm, TextField } from '@gateway/console-ui/form'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@gateway/console-ui/ui/card'
import { CheckCircle2 } from 'lucide-react'

const verifySchema = z.object({
  token: z.string().trim().min(16, '请填写完整的邮箱验证令牌').max(256),
})

export function VerifyEmailPage({ initialToken }: { initialToken?: string }) {
  const [verified, setVerified] = useState(false)

  return (
    <div className='relative flex min-h-svh items-center justify-center bg-[var(--bg-surface-subtle)] p-4'>
      <div className='fixed top-4 right-4 z-10'>
        <ThemeSwitch />
      </div>
      <div className='w-full max-w-md space-y-5'>
        <div className='flex items-center justify-center gap-2.5'>
          <Logo className='size-9' />
          <div className='leading-tight'>
            <div className='text-[15px] font-bold tracking-tight text-[var(--text-primary)]'>
              Super Token Gateway
            </div>
            <div className='text-[12px] text-[var(--text-muted)]'>
              开发者门户
            </div>
          </div>
        </div>
        <Card>
          <CardHeader className='border-b border-[var(--border-subtle)] pb-4'>
            <CardTitle>验证邮箱地址</CardTitle>
            <CardDescription>
              输入验证邮件中的令牌完成邮箱验证（24 小时内有效，一次性使用）。
            </CardDescription>
          </CardHeader>
          <CardContent className='space-y-4'>
            {verified ? (
              <Alert>
                <CheckCircle2 className='size-4 text-emerald-600' />
                <AlertTitle>邮箱已验证成功</AlertTitle>
                <AlertDescription className='text-xs'>
                  你的账号邮箱状态已更新为「已验证」，现在可以返回控制台继续使用。
                </AlertDescription>
              </Alert>
            ) : (
              <ApiForm
                schema={verifySchema}
                defaultValues={{ token: initialToken ?? '' }}
                submitText='确认验证邮箱'
                successText='邮箱验证成功'
                onSubmit={({ token }) =>
                  authApi.confirmEmailVerification(token)
                }
                onDone={() => setVerified(true)}
              >
                {({ control }) => (
                  <div className='full'>
                    <TextField
                      control={control}
                      name='token'
                      label='验证令牌'
                      placeholder='粘贴邮件中的验证令牌'
                    />
                  </div>
                )}
              </ApiForm>
            )}
            <div className='flex justify-between text-xs text-muted-foreground'>
              <Link to='/account' className='underline underline-offset-4'>
                返回账号与安全
              </Link>
              <Link to='/sign-in' className='underline underline-offset-4'>
                前往登录
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
