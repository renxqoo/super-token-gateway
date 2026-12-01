import { z } from 'zod'
import { Link, useNavigate } from '@tanstack/react-router'
import { authApi } from '@/api'
import { toSession } from '@/api/http'
import { useAuthStore } from '@/stores/auth-store'
import { emailSchema, newPasswordSchema, requiredText } from '@/lib/validation'
import { ApiForm, PasswordField, TextField } from '@/components/form'
import { AuthLayout } from './auth-layout'

const schema = z.object({
  email: emailSchema,
  display_name: requiredText('显示名称', 120),
  password: newPasswordSchema,
  bootstrap_token: z.string().min(1, '请填写初始化令牌'),
})

export function Bootstrap() {
  const navigate = useNavigate()
  return (
    <AuthLayout
      title='创建首个管理员'
      description='使用服务端配置的初始化邮箱和令牌。已有管理员时不能再次初始化。'
      footer={
        <Link to='/sign-in' className='underline underline-offset-4'>
          返回登录
        </Link>
      }
    >
      <ApiForm
        schema={schema}
        defaultValues={{
          email: '',
          display_name: '',
          password: '',
          bootstrap_token: '',
        }}
        onSubmit={authApi.bootstrap}
        successText='管理员已创建'
        submitText='创建并登录'
        onDone={({ data }) => {
          useAuthStore.getState().setSession(toSession(data))
          void navigate({ to: '/', replace: true })
        }}
      >
        {({ control }) => (
          <>
            <TextField
              control={control}
              name='email'
              label='邮箱'
              type='email'
            />
            <TextField control={control} name='display_name' label='显示名称' />
            <div className='full'>
              <PasswordField
                control={control}
                name='password'
                label='密码'
                autoComplete='new-password'
              />
            </div>
            <div className='full'>
              <PasswordField
                control={control}
                name='bootstrap_token'
                label='初始化令牌'
              />
            </div>
          </>
        )}
      </ApiForm>
    </AuthLayout>
  )
}
