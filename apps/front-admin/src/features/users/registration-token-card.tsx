import { useState } from 'react'
import { z } from 'zod'
import { authApi } from '@/api'
import { formatDateTime } from '@/lib/datetime'
import { emailSchema } from '@/lib/validation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { CopyableText } from '@/components/display/copyable-text'
import { ApiForm, TextField } from '@/components/form'
import { SectionCard } from '@/components/page/section-card'

const registrationSchema = z.object({ email: emailSchema })

type IssuedToken = { registration_token: string; expires_at: string }

export function RegistrationTokenCard() {
  const [issued, setIssued] = useState<IssuedToken | null>(null)
  return (
    <SectionCard
      title='签发注册令牌'
      description='供尚无账号的邮箱注册，15 分钟内有效，离开此页后无法再次查看。待激活用户请使用上方邮件邀请。'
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
