import { useState } from 'react'
import { z } from 'zod'
import { Link, useRouter } from '@tanstack/react-router'
import { authApi } from '@/api'
import { Logo } from '@gateway/console-ui/chrome/logo'
import { ThemeSwitch } from '@gateway/console-ui/chrome/theme-switch'
import { ApiForm, PasswordField, TextField } from '@gateway/console-ui/form'
import {
  emailSchema,
  newPasswordSchema,
} from '@gateway/console-ui/lib/validation'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@gateway/console-ui/ui/card'

const requestResetSchema = z.object({
  email: emailSchema,
})

const confirmResetSchema = z
  .object({
    token: z.string().trim().min(16, '请填写完整的重置令牌').max(256),
    new_password: newPasswordSchema,
    confirmation: z.string(),
  })
  .refine((val) => val.new_password === val.confirmation, {
    path: ['confirmation'],
    error: '两次填写的密码不一致',
  })

export function ResetPasswordPage({
  initialToken,
  activationMode = false,
}: {
  initialToken?: string
  activationMode?: boolean
}) {
  const router = useRouter()
  const [mode, setMode] = useState<'request' | 'confirm'>(
    initialToken || activationMode ? 'confirm' : 'request'
  )
  const [requestSent, setRequestSent] = useState(false)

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
            <CardTitle>
              {mode === 'request'
                ? '找回登录密码'
                : activationMode
                  ? '激活账号并设置登录密码'
                  : '设置新的登录密码'}
            </CardTitle>
            <CardDescription>
              {mode === 'request'
                ? '输入注册邮箱后，系统会将重置密码链接入队邮件投递（30 分钟内有效）。'
                : activationMode
                  ? '您的客户账户已开通，请设置您的登录密码以完成邮箱验证并激活账号。'
                  : '输入邮件中的重置令牌并设置新密码，提交后所有历史登录会话将立即失效。'}
            </CardDescription>
          </CardHeader>
          <CardContent className='space-y-4'>
            {requestSent && mode === 'request' && (
              <Alert>
                <AlertTitle>重置请求已受理</AlertTitle>
                <AlertDescription className='text-xs'>
                  若该邮箱已注册且处于正常状态，重置邮件已进入发送队列。请查收邮箱链接，或点击下方按钮直接凭令牌重置。
                </AlertDescription>
              </Alert>
            )}

            {mode === 'request' ? (
              <ApiForm
                schema={requestResetSchema}
                defaultValues={{ email: '' }}
                submitText='发送重置邮件'
                successText='重置请求已受理'
                onSubmit={({ email }) => authApi.requestPasswordReset(email)}
                onDone={() => setRequestSent(true)}
              >
                {({ control }) => (
                  <div className='full'>
                    <TextField
                      control={control}
                      name='email'
                      label='注册邮箱'
                      type='email'
                      autoComplete='email'
                    />
                  </div>
                )}
              </ApiForm>
            ) : (
              <ApiForm
                schema={confirmResetSchema}
                defaultValues={{
                  token: initialToken ?? '',
                  new_password: '',
                  confirmation: '',
                }}
                submitText={
                  activationMode ? '激活账号并设置密码' : '确认重置密码'
                }
                successText={
                  activationMode
                    ? '账号已激活，请使用新密码登录'
                    : '密码已重置，请使用新密码登录'
                }
                onSubmit={({ token, new_password }) =>
                  authApi.confirmPasswordReset({ token, new_password })
                }
                onDone={() => {
                  void router.navigate({ to: '/sign-in' })
                }}
              >
                {({ control }) => (
                  <>
                    <div className='full'>
                      <TextField
                        control={control}
                        name='token'
                        label={activationMode ? '激活令牌' : '重置令牌'}
                        placeholder={
                          activationMode
                            ? '粘贴激活链接中的激活令牌'
                            : '粘贴邮件中的重置令牌'
                        }
                      />
                    </div>
                    <PasswordField
                      control={control}
                      name='new_password'
                      label='新密码'
                      autoComplete='new-password'
                    />
                    <PasswordField
                      control={control}
                      name='confirmation'
                      label='确认新密码'
                      autoComplete='new-password'
                    />
                  </>
                )}
              </ApiForm>
            )}

            <div className='flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground'>
              {!(mode === 'confirm' && activationMode) && (
                <Button
                  type='button'
                  variant='link'
                  size='sm'
                  className='h-auto p-0 text-xs'
                  onClick={() =>
                    setMode(mode === 'request' ? 'confirm' : 'request')
                  }
                >
                  {mode === 'request'
                    ? '已有重置令牌？直接重设'
                    : '重新申请重置邮件'}
                </Button>
              )}
              <Link
                to='/sign-in'
                className='ml-auto underline underline-offset-4'
              >
                返回登录
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
