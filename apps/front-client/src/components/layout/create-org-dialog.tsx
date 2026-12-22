import { useMemo } from 'react'
import { z } from 'zod'
import { orgsApi } from '@/api'
import { type Organization } from '@/api/orgs'
import { currencySelectLabel } from '@/lib/money'
import {
  currencyCodeSchema,
  organizationSlugSchema,
  requiredText,
} from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { FormDialog, SelectField, TextField } from '@/components/form'

const createOrgSchema = z.object({
  name: requiredText('组织名称', 120),
  slug: organizationSlugSchema,
  settlement_currency: currencyCodeSchema,
  referral_code: z.string().trim().max(64),
})

type CreateOrgDialogProps = {
  onCreated?: (org: Organization) => void
  onClose: () => void
}

export function CreateOrgDialog({ onCreated, onClose }: CreateOrgDialogProps) {
  const { settlementCurrencies } = useCurrencies()

  const currencyOptions = useMemo(
    () =>
      settlementCurrencies.map((item) => ({
        value: item.code,
        label: currencySelectLabel(item),
      })),
    [settlementCurrencies]
  )

  const defaultCurrency =
    settlementCurrencies.find((item) => item.code === 'USD')?.code ??
    settlementCurrencies[0]?.code ??
    'USD'

  return (
    <FormDialog
      title='创建新组织'
      description='为团队或独立项目创建新的工作空间。结算币种在产生首笔充值、消费、赠金或订阅流水前可随时修改。'
      schema={createOrgSchema}
      defaultValues={{
        name: '',
        slug: '',
        settlement_currency: defaultCurrency,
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
            label='结算币种'
            description='支持平台启用的所有结算币种；产生首笔账务活动后将自动锁定。'
            options={currencyOptions}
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
