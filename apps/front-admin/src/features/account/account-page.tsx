import { useEffect } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { authApi } from '@/api'
import { useAuthStore } from '@/stores/auth-store'
import { newPasswordSchema } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { ApiForm, PasswordField } from '@/components/form'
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

export function AccountPage() {
  const query = useQuery({ queryKey: ['me'], queryFn: authApi.me })
  const setUser = useAuthStore((state) => state.setUser)
  useEffect(() => {
    if (query.data?.user) setUser(query.data.user)
  }, [query.data?.user, setUser])
  return (
    <PageLayout
      title='账号安全'
      description='查看当前管理员账号并修改登录密码。签发用户注册令牌已归位至「用户与邀请」。'
      actions={
        <Button variant='outline' asChild>
          <Link to='/users' search={{ tab: 'invitations' }}>
            前往用户邀请与注册令牌
          </Link>
        </Button>
      }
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
      <PasswordCard />
    </PageLayout>
  )
}
