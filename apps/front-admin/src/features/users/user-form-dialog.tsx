import { z } from 'zod'
import { usersApi } from '@/api'
import { type WriteResult } from '@/api/http'
import { type PlatformUser } from '@/api/users'
import { emailSchema, requiredText } from '@/lib/validation'
import { FormDialog, TextField } from '@/components/form'
import { useIntentId } from '@/features/shared/use-intent-id'

const schema = z.object({
  email: emailSchema,
  display_name: requiredText('显示名称', 120),
})

const resetPasswordSchema = z
  .object({
    password: z
      .string()
      .min(8, '新密码至少 8 个字符')
      .max(128, '新密码最多 128 个字符'),
    confirm_password: z.string().min(1, '请再次输入新密码'),
  })
  .refine((data) => data.password === data.confirm_password, {
    message: '两次输入的密码不一致',
    path: ['confirm_password'],
  })

type UserFormDialogProps = { mode: 'create' | 'invite'; onClose: () => void }

export function UserFormDialog({ mode, onClose }: UserFormDialogProps) {
  const ids = useIntentId()
  const inviting = mode === 'invite'
  return (
    <FormDialog
      title={inviting ? '邀请用户' : '创建用户'}
      description={
        inviting
          ? '系统会向该邮箱发送激活邀请，服务端需要先配置邮件发送。'
          : '只创建待激活账号，不发送邮件。还需要在“用户邀请”中向同一邮箱发送邀请，用户才能激活。'
      }
      schema={schema}
      defaultValues={{ email: '', display_name: '' }}
      submitText={inviting ? '发送邀请' : '创建'}
      successText={inviting ? '邀请已创建' : '用户已创建'}
      refresh={['users', 'invitations']}
      onSubmit={(values): Promise<WriteResult<unknown>> => {
        const body = { id: ids.idFor(values), ...values }
        return inviting ? usersApi.invite(body) : usersApi.create(body)
      }}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField control={control} name='email' label='邮箱' type='email' />
          <TextField control={control} name='display_name' label='显示名称' />
        </>
      )}
    </FormDialog>
  )
}

export function ResetPasswordDialog({
  user,
  onClose,
}: {
  user: Pick<PlatformUser, 'id' | 'email' | 'display_name'>
  onClose: () => void
}) {
  return (
    <FormDialog
      title='重置用户密码'
      description={`重置 ${user.display_name || user.email}（${user.email}）的登录密码，操作成功后该用户的所有现有登录会话会立即失效。`}
      schema={resetPasswordSchema}
      defaultValues={{ password: '', confirm_password: '' }}
      submitText='确认重置'
      successText='密码已重置并撤销原有登录会话'
      refresh={['users']}
      onSubmit={(values) =>
        usersApi.resetPassword(user.id, { password: values.password })
      }
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField
            control={control}
            name='password'
            label='新密码'
            type='password'
            autoComplete='new-password'
            description='至少 8 个字符。'
          />
          <TextField
            control={control}
            name='confirm_password'
            label='确认新密码'
            type='password'
            autoComplete='new-password'
          />
        </>
      )}
    </FormDialog>
  )
}
