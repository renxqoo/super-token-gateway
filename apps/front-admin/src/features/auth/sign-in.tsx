import { z } from 'zod'
import { Link, useNavigate, useRouter, useSearch } from '@tanstack/react-router'
import { authApi } from '@/api'
import { toSession } from '@/api/http'
import { useAuthStore } from '@/stores/auth-store'
import { safeRedirect } from '@/lib/safe-redirect'
import { ApiForm, PasswordField, TextField } from '@/components/form'
import { AuthLayout } from './auth-layout'

const schema = z.object({
  email: z
    .string()
    .trim()
    .min(1, '请填写邮箱或用户名')
    .max(200, '邮箱或用户名不能超过 200 个字符'),
  password: z.string().min(1, '请填写密码').max(128, '密码不能超过 128 个字符'),
})

export function SignIn() {
  const { redirect } = useSearch({ from: '/(auth)/sign-in' })
  const { history } = useRouter()
  const navigate = useNavigate()

  return (
    <AuthLayout
      title='登录'
      description='仅限平台管理员登录。关闭此标签页后需要重新登录。'
      footer={
        <span>
          首次部署？{' '}
          <Link to='/bootstrap' className='underline underline-offset-4'>
            创建首个管理员
          </Link>
        </span>
      }
    >
      <ApiForm
        schema={schema}
        defaultValues={{ email: '', password: '' }}
        onSubmit={authApi.login}
        successText='登录成功'
        submitText='登录'
        onDone={({ data }) => {
          useAuthStore.getState().setSession(toSession(data))
          const target = safeRedirect(redirect)
          if (target === '/') void navigate({ to: '/', replace: true })
          else history.replace(target)
        }}
      >
        {({ control }) => (
          <>
            <div className='full'>
              <TextField
                control={control}
                name='email'
                label='邮箱或用户名'
                type='text'
                autoComplete='username'
              />
            </div>
            <div className='full'>
              <PasswordField
                control={control}
                name='password'
                label='密码'
                autoComplete='current-password'
              />
            </div>
          </>
        )}
      </ApiForm>
    </AuthLayout>
  )
}
