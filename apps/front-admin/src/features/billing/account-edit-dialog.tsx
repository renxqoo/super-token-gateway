import { z } from 'zod'
import { financeApi } from '@/api'
import { type BillingAccount } from '@/api/finance'
import { atomsToDecimal, decimalToAtoms } from '@/lib/money'
import { amount, integer, requiredText } from '@/lib/validation'
import {
  FormDialog,
  NumberField,
  SwitchField,
  TextField,
} from '@/components/form'

const schema = z.object({
  name: requiredText('账户名称', 120),
  rpm: integer('RPM', 1, 10_000_000),
  tpm: integer('TPM', 1, Number.MAX_SAFE_INTEGER),
  concurrency: integer('并发数', 1, 1_000_000),
  customer_group_id: z
    .string()
    .trim()
    .max(120, '客户分组 ID 最多 120 个字符')
    .transform((value) => (value === '' ? null : value)),
  spend_limit: z
    .union([z.literal(''), amount('开发者密钥消费上限', { allowZero: true })])
    .transform((value) =>
      value === '' ? null : decimalToAtoms(value, { allowZero: true })
    ),
  max_keys: integer('开发者最大密钥数', 1, 1000).optional(),
  enabled: z.boolean(),
})

type AccountEditDialogProps = { account: BillingAccount; onClose: () => void }

export function AccountEditDialog({
  account,
  onClose,
}: AccountEditDialogProps) {
  return (
    <FormDialog
      title='编辑计费账户'
      description={`${account.name}（${account.currency}）`}
      schema={schema}
      defaultValues={{
        name: account.name,
        rpm: account.rpm,
        tpm: account.tpm,
        concurrency: account.concurrency,
        customer_group_id: account.customerGroupId ?? '',
        spend_limit:
          account.developerKeySpendLimitAtoms === null
            ? ''
            : atomsToDecimal(account.developerKeySpendLimitAtoms),
        max_keys: account.developerMaxActiveKeys ?? undefined,
        enabled: account.enabled,
      }}
      successText='计费账户已更新'
      refresh={['billing-accounts']}
      onSubmit={({ spend_limit, max_keys, ...values }) =>
        financeApi.updateBillingAccount(account.id, {
          ...values,
          developer_key_spend_limit_atoms: spend_limit,
          developer_max_active_keys: max_keys ?? null,
        })
      }
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField control={control} name='name' label='账户名称' />
          <TextField
            control={control}
            name='customer_group_id'
            label='客户分组 ID（选填）'
            description='用于匹配商务调价规则的 customer_group_id，留空表示不分组。'
          />
          <NumberField control={control} name='rpm' label='RPM' />
          <NumberField control={control} name='tpm' label='TPM' />
          <NumberField control={control} name='concurrency' label='并发数' />
          <TextField
            control={control}
            name='spend_limit'
            label='开发者密钥消费上限'
            description='留空表示不设上限。'
            suffix={account.currency}
          />
          <NumberField
            control={control}
            name='max_keys'
            label='开发者最大密钥数'
            description='留空表示不设上限。'
          />
          <div className='full'>
            <SwitchField control={control} name='enabled' label='启用账户' />
          </div>
        </>
      )}
    </FormDialog>
  )
}
