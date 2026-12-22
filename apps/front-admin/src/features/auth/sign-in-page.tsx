import { useEffect } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { authApi, quickstartApi } from '@/api'
import { Rocket } from 'lucide-react'
import { useAuthStore } from '@/stores/auth-store'
import { safeRedirect } from '@/lib/safe-redirect'
import { emailSchema } from '@/lib/validation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ApiForm, PasswordField, TextField } from '@/components/form'
import { resolveDocumentTitle } from '@/components/layout/route-title'
import { AuthLayout } from './auth-layout'

const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, '请填写密码').max(128, '密码过长'),
})

type SignInPageProps = {
  redirectTo?: string
}

export function SignInPage({ redirectTo }: SignInPageProps) {
  const navigate = useNavigate()
  const setSession = useAuthStore((state) => state.setSession)

  useEffect(() => {
    document.title = resolveDocumentTitle('/sign-in')
  }, [])

  const statusQuery = useQuery({
    queryKey: ['quickstart-status'],
    queryFn: () => quickstartApi.getStatus(),
    retry: false,
  })

  useEffect(() => {
    if (
      statusQuery.data &&
      !statusQuery.data.initialized &&
      !statusQuery.data.has_super_admin
    ) {
      void navigate({ to: '/quickstart', replace: true })
    }
  }, [navigate, statusQuery.data])

  const needsSetup =
    statusQuery.data !== undefined && !statusQuery.data.initialized
  const showQuickstartLink =
    statusQuery.data !== undefined && !statusQuery.data.has_super_admin

  return (
    <AuthLayout>
      <div className='space-y-6'>
        <div className='space-y-1 text-center'>
          <h1 className='text-xl font-semibold tracking-tight'>管理员登录</h1>
          <p className='text-sm text-muted-foreground'>
            使用平台超级管理员账号登录（HttpOnly Cookie 会话）
          </p>
        </div>

        {needsSetup && (
          <Alert>
            <Rocket className='size-4' />
            <AlertTitle>平台尚未完成初始化配置</AlertTitle>
            <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
              <span>
                {showQuickstartLink
                  ? '可通过 60 秒快速向导一键配置渠道、模型和首个测试 API Key。'
                  : '请先登录超级管理员账号，随后将自动引导至 60 秒快速向导完成渠道与模型配置。'}
              </span>
              {showQuickstartLink && (
                <Button size='sm' variant='outline' asChild>
                  <Link to='/quickstart'>进入快速向导</Link>
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}

        <ApiForm
          schema={signInSchema}
          defaultValues={{ email: '', password: '' }}
          submitText='登录管理后台'
          successText='登录成功'
          onSubmit={(values) => authApi.login(values)}
          onDone={({ data }) => {
            setSession({ user: data.user, session: data.session })
            if (needsSetup) {
              void navigate({ to: '/quickstart', replace: true })
              return
            }
            const target = safeRedirect(redirectTo)
            void navigate({ href: target, replace: true })
          }}
        >
          {({ control }) => (
            <div className='full space-y-4'>
              <TextField
                control={control}
                name='email'
                label='管理员邮箱'
                type='email'
                placeholder='admin@example.com'
                autoComplete='username'
              />
              <PasswordField
                control={control}
                name='password'
                label='密码'
                autoComplete='current-password'
              />
            </div>
          )}
        </ApiForm>

        {showQuickstartLink && (
          <div className='text-center text-xs text-muted-foreground'>
            <Link
              to='/quickstart'
              className='underline underline-offset-4 hover:text-foreground'
            >
              首次部署？前往快速向导
            </Link>
          </div>
        )}
      </div>
    </AuthLayout>
  )
}
