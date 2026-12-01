import { z } from 'zod'
import { usersApi } from '@/api'
import { type WriteResult } from '@/api/http'
import { emailSchema, requiredText } from '@/lib/validation'
import { FormDialog, TextField } from '@/components/form'
import { useIntentId } from '@/features/shared/use-intent-id'

const schema = z.object({
  email: emailSchema,
  display_name: requiredText('显示名称', 120),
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
