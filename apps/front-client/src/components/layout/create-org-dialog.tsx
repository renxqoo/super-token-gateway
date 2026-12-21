import { z } from 'zod'
import { orgsApi } from '@/api'
import { type Organization } from '@/api/orgs'
import { organizationSlugSchema, requiredText } from '@/lib/validation'
import { FormDialog, SelectField, TextField } from '@/components/form'

const createOrgSchema = z.object({
  name: requiredText('组织名称', 120),
  slug: organizationSlugSchema,
  settlement_currency: z.enum(['USD', 'POINTS']),
  referral_code: z.string().trim().max(64),
})

type CreateOrgDialogProps = {
  onCreated?: (org: Organization) => void
  onClose: () => void
}

export function CreateOrgDialog({ onCreated, onClose }: CreateOrgDialogProps) {
  return (
    <FormDialog
      title='创建新组织'
      description='为团队或独立项目创建新的工作空间。结算币种在组织创建后将永久锁定，不可修改。'
      schema={createOrgSchema}
      defaultValues={{
        name: '',
        slug: '',
        settlement_currency: 'USD',
        referral_code: '',
      }}
      submitText='创建组织'
      successText='组织已创建'
      refresh={['client-orgs']}
      onSubmit={({ name, slug, settlement_currency, referral_code }) =>
        orgsApi.createOrg({
          name,
          settlement_currency,
          ...(slug ? { slug } : {}),
          ...(referral_code ? { referral_code } : {}),
        })
      }
      onDone={({ data }) => onCreated?.(data.organization)}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <div className='full'>
            <TextField
              control={control}
              name='name'
              label='组织名称'
              placeholder='例如：Acme AI Studio'
            />
          </div>
          <TextField
            control={control}
            name='slug'
            label='组织标识 Slug（选填）'
            placeholder='acme-ai'
          />
          <SelectField
            control={control}
            name='settlement_currency'
            label='结算币种（创建后锁定）'
            description='USD 按 9 位小数美元计费；POINTS 按 6 位小数积分计费，创建后无法更改。'
            options={[
              { value: 'USD', label: 'USD（美元 · 9 位小数）' },
              { value: 'POINTS', label: 'POINTS（积分 · 6 位小数）' },
            ]}
          />
          <div className='full'>
            <TextField
              control={control}
              name='referral_code'
              label='推荐码（选填）'
              placeholder='填写好友组织的推荐码'
            />
          </div>
        </>
      )}
    </FormDialog>
  )
}
