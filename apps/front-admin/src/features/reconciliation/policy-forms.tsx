import { useState } from 'react'
import { z } from 'zod'
import { financeApi } from '@/api'
import {
  amount,
  currencySchema,
  integer,
  optionalUuid,
  uuidSchema,
} from '@/lib/validation'
import { Amount } from '@/components/display/amount'
import { DetailList } from '@/components/display/detail-list'
import {
  ApiForm,
  ComboboxField,
  NumberField,
  SwitchField,
  TextField,
} from '@/components/form'
import { SectionCard } from '@/components/page/section-card'
import { CurrencyField } from '@/features/shared/currency-select'
import {
  useBillingAccounts,
  useChannels,
} from '@/features/shared/entity-options'

type SavedLimit = { currency: string; limit_atoms: string; used_atoms: string }

const budgetSchema = z.object({
  currency: currencySchema,
  limit_decimal: amount('预算上限', { allowZero: true }),
})

const policySchema = z.object({
  billing_account_id: optionalUuid,
  channel_id: uuidSchema,
  supplier_currency: currencySchema,
  age_seconds: integer('最短账龄', 1, 2_147_483_647),
  max_customer_decimal: amount('单笔客户金额上限'),
  limit_decimal: amount('累计上限'),
  include_historical: z.boolean(),
  enabled: z.boolean(),
})

function SavedResult({ value }: { value: SavedLimit }) {
  return (
    <DetailList
      items={[
        {
          label: '已保存的上限',
          value: <Amount atoms={value.limit_atoms} currency={value.currency} />,
        },
        {
          label: '已使用',
          value: <Amount atoms={value.used_atoms} currency={value.currency} />,
        },
      ]}
    />
  )
}

export function BudgetForm() {
  const [saved, setSaved] = useState<SavedLimit | null>(null)
  return (
    <SectionCard
      title='对账预算'
      description='按币种设置预算。后端没有查询接口，这里无法显示现有预算，保存会直接覆盖。'
    >
      <ApiForm
        schema={budgetSchema}
        defaultValues={{ currency: '', limit_decimal: '' }}
        submitText='保存预算'
        successText='对账预算已保存'
        onSubmit={async ({ currency, limit_decimal }) => {
          const { data, pending } = await financeApi.saveReconciliationBudget(
            currency,
            { limit_decimal }
          )
          return { pending, data: { ...data, currency } }
        }}
        onDone={({ data }) => setSaved(data)}
      >
        {({ control }) => (
          <>
            <CurrencyField control={control} name='currency' label='币种' />
            <TextField
              control={control}
              name='limit_decimal'
              label='预算上限'
              description='可以为 0。'
            />
          </>
        )}
      </ApiForm>
      {saved && <SavedResult value={saved} />}
    </SectionCard>
  )
}

export function PolicyForm() {
  const accounts = useBillingAccounts()
  const channels = useChannels()
  const [saved, setSaved] = useState<SavedLimit | null>(null)
  return (
    <SectionCard
      title='对账策略'
      description='按计费账户、渠道和上游币种设置策略。后端没有查询接口，保存会直接覆盖相同组合的现有策略。'
    >
      <ApiForm
        schema={policySchema}
        defaultValues={{
          billing_account_id: '',
          channel_id: '',
          supplier_currency: '',
          age_seconds: 86_400,
          max_customer_decimal: '',
          limit_decimal: '',
          include_historical: false,
          enabled: false,
        }}
        submitText='保存策略'
        successText='对账策略已保存'
        refresh={['reconciliation-cases']}
        onSubmit={async ({ billing_account_id, ...values }) => {
          const { data, pending } = await financeApi.saveReconciliationPolicy({
            ...values,
            billing_account_id: billing_account_id ?? null,
          })
          return {
            pending,
            data: { ...data, currency: values.supplier_currency },
          }
        }}
        onDone={({ data }) => setSaved(data)}
      >
        {({ control }) => (
          <>
            <ComboboxField
              control={control}
              name='billing_account_id'
              label='计费账户'
              options={accounts.options}
              loading={accounts.loading}
              emptyLabel='全部账户'
            />
            <ComboboxField
              control={control}
              name='channel_id'
              label='渠道'
              options={channels.options}
              loading={channels.loading}
            />
            <CurrencyField
              control={control}
              name='supplier_currency'
              label='上游币种'
            />
            <NumberField
              control={control}
              name='age_seconds'
              label='最短账龄（秒）'
            />
            <TextField
              control={control}
              name='max_customer_decimal'
              label='单笔客户金额上限'
            />
            <TextField
              control={control}
              name='limit_decimal'
              label='累计上限'
            />
            <SwitchField
              control={control}
              name='include_historical'
              label='包含历史请求'
            />
            <SwitchField control={control} name='enabled' label='启用策略' />
          </>
        )}
      </ApiForm>
      {saved && <SavedResult value={saved} />}
    </SectionCard>
  )
}
