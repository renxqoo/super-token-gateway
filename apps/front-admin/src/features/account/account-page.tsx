import { useEffect, useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { authApi } from '@/api'
import { useAuthStore } from '@/stores/auth-store'
import { formatDateTime } from '@/lib/datetime'
import { emailSchema, newPasswordSchema } from '@/lib/validation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { ApiForm, PasswordField, TextField } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'

const passwordSchema = z
  .object({
    current_password: z
      .string()
      .min(1, '请填写当前密码')
      .max(128, '密码不能超过 128 个字符'),
    new_password: newPasswordSchema,
    confirmation: z.string(),
  })
  .refine((value) => value.new_password === value.confirmation, {
    path: ['confirmation'],
    error: '两次填写的新密码不一致',
  })

const registrationSchema = z.object({ email: emailSchema })

type IssuedToken = { registration_token: string; expires_at: string }

function PasswordCard() {
  return (
    <SectionCard
      title='修改密码'
      description='修改后，你在其他位置的管理员登录会全部失效。'
    >
      <ApiForm
        schema={passwordSchema}
        defaultValues={{
          current_password: '',
          new_password: '',
          confirmation: '',
        }}
        onSubmit={({ current_password, new_password }) =>
          authApi.changePassword({ current_password, new_password })
        }
        successText='密码已修改'
        submitText='修改密码'
        resetOnDone
      >
        {({ control }) => (
          <>
            <div className='full'>
              <PasswordField
                control={control}
                name='current_password'
                label='当前密码'
                autoComplete='current-password'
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
    </SectionCard>
  )
}

function RegistrationTokenCard() {
  const [issued, setIssued] = useState<IssuedToken | null>(null)
  return (
    <SectionCard
      title='签发注册令牌'
      description='供尚无账号的邮箱注册，15 分钟内有效，离开此页后无法再次查看。待激活用户请使用邮件邀请。'
    >
      <ApiForm
        schema={registrationSchema}
        defaultValues={{ email: '' }}
        onSubmit={(values) => {
          setIssued(null)
          return authApi.createRegistrationToken(values)
        }}
        successText='注册令牌已签发'
        submitText='签发令牌'
        onDone={({ data }) => setIssued(data)}
      >
        {({ control }) => (
          <div className='full'>
            <TextField
              control={control}
              name='email'
              label='用户邮箱'
              type='email'
            />
          </div>
        )}
      </ApiForm>
      {issued && (
        <Alert>
          <AlertTitle>请通过安全渠道交给用户</AlertTitle>
          <AlertDescription>
            <CopyableText
              value={issued.registration_token}
              className='max-w-72'
            />
            <span>有效期至 {formatDateTime(issued.expires_at)}</span>
          </AlertDescription>
        </Alert>
      )}
    </SectionCard>
  )
}

export function AccountPage() {
  const query = useQuery({ queryKey: ['me'], queryFn: authApi.me })
  const setUser = useAuthStore((state) => state.setUser)
  useEffect(() => {
    if (query.data?.user) setUser(query.data.user)
  }, [query.data?.user, setUser])
  return (
    <PageLayout
      title='账号安全'
      description='查看当前账号、修改密码，以及为用户签发注册令牌。'
    >
      <SectionCard title='当前账号'>
        <QueryContent query={query}>
          {({ user }) => (
            <DetailList
              items={[
                { label: '名称', value: user.display_name },
                { label: '邮箱', value: user.email },
                {
                  label: '用户 ID',
                  value: <CopyableText value={user.id} />,
                },
                {
                  label: '平台管理员',
                  value: user.is_platform_admin ? '是' : '否',
                },
              ]}
            />
          )}
        </QueryContent>
      </SectionCard>
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <PasswordCard />
        <RegistrationTokenCard />
      </div>
    </PageLayout>
  )
}
