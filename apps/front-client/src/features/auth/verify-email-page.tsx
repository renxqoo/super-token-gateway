import { useState } from 'react'
import { z } from 'zod'
import { Link } from '@tanstack/react-router'
import { authApi } from '@/api'
import { CheckCircle2 } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { ApiForm, TextField } from '@/components/form'

const verifySchema = z.object({
  token: z.string().trim().min(16, '请填写完整的邮箱验证令牌').max(256),
})

export function VerifyEmailPage({ initialToken }: { initialToken?: string }) {
  const [verified, setVerified] = useState(false)

  return (
    <div className='flex min-h-svh items-center justify-center bg-muted/30 p-4'>
      <div className='w-full max-w-md space-y-4'>
        <div className='flex items-center justify-center gap-2.5'>
          <div className='flex size-9 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground'>
            ST
          </div>
          <div>
            <div className='font-semibold'>Super Token Gateway</div>
            <div className='text-xs text-muted-foreground'>开发者控制台</div>
          </div>
        </div>
        <Card>
          <CardHeader>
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
