import { z } from 'zod'
import { upstreamApi } from '@/api'
import { type UpstreamAccount } from '@/api/upstream'
import {
  amount,
  currencySchema,
  optionalText,
  reasonSchema,
  referenceSchema,
  requiredText,
} from '@/lib/validation'
import {
  FormDialog,
  SelectField,
  SwitchField,
  TextField,
  TextareaField,
} from '@/components/form'
import { CurrencyField } from '@/features/shared/currency-select'
import { createReference } from '@/features/shared/external-reference'
import { OnboardingSteps } from './onboarding-steps'
import { defaultUpstreamCurrency } from './upstream-balance-utils'
import { upstreamStateOptions } from './upstream-options'

type AccountDialogProps = { account: UpstreamAccount; onClose: () => void }

const stateSchema = z.enum(['ACTIVE', 'DISABLED', 'RECONCILE_REQUIRED'])

const accountSchema = z.object({
  name: requiredText('账户名称', 120),
  state: stateSchema,
})

const rechargeSchema = z.object({
  currency: currencySchema,
  amount_decimal: amount('充值金额'),
  external_ref: referenceSchema,
  reason: optionalText('备注', 500),
})

const adjustmentSchema = z.object({
  currency: currencySchema,
  delta_decimal: amount('调整金额', { allowNegative: true }),
  external_ref: referenceSchema,
  allow_negative: z.boolean(),
  reason: reasonSchema,
})

const balanceRefresh = [
  'upstream-balances',
  'upstream-balance',
  'upstream-accounts',
  'transactions',
]

export function UpstreamAccountDialog({
  account,
  onClose,
  onCreated,
}: {
  account?: UpstreamAccount
  onClose: () => void
  onCreated?: (account: UpstreamAccount) => void
}) {
  const currentState = account?.gateway_state ?? account?.state ?? 'ACTIVE'
  return (
    <FormDialog
      title={account ? '编辑上游账户' : '创建上游账户'}
      description={
        account ? (
          '如果网关侧状态已变化，请刷新后重试。'
        ) : (
          <>
            <OnboardingSteps current='创建账户' />
            <p>填写便于识别的账户名称。</p>
          </>
        )
      }
      schema={accountSchema}
      defaultValues={{ name: account?.name ?? '', state: currentState }}
      successText='上游账户已保存'
      submitText={account ? '保存' : '创建并配置渠道'}
      closeOnSuccess={!onCreated}
      refresh={['upstream-accounts']}
      onDone={({ data }: { data: UpstreamAccount }) => {
        if (!account) onCreated?.(data)
      }}
      onSubmit={async ({ name, state }) => {
        if (!account) return upstreamApi.createAccount({ name, state })
        const patch = {
          ...(name === account.name ? {} : { name }),
          ...(state === currentState
            ? {}
            : { state, expected_state: currentState }),
        }
        if (Object.keys(patch).length === 0)
          return { data: account, pending: false }
        return upstreamApi.updateAccount(account.id, patch)
      }}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <div className='full'>
            <TextField control={control} name='name' label='账户显示名' />
          </div>
          {account && (
            <SelectField
              control={control}
              name='state'
              label='账户状态'
              options={upstreamStateOptions}
              disabled={!account.gateway_state}
            />
          )}
        </>
      )}
    </FormDialog>
  )
}

export function UpstreamRechargeDialog({
  account,
  onClose,
}: AccountDialogProps) {
  return (
    <FormDialog
      title='登记上游充值'
      description={`为 ${account.name}（账户尾号 ${account.id.slice(-8)}）登记已确认到账的充值。登记完成后更新本地账本。`}
      schema={rechargeSchema}
      defaultValues={{
        currency: defaultUpstreamCurrency(account.balances),
        amount_decimal: '',
        external_ref: '',
        reason: '',
      }}
      submitText='确认登记'
      successText='上游充值已登记'
      refresh={balanceRefresh}
      onSubmit={(values) => upstreamApi.rechargeAccount(account.id, values)}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField control={control} name='amount_decimal' label='充值金额' />
          <CurrencyField
            control={control}
            name='currency'
            label='币种'
            existingCodes={account.balances?.map((balance) => balance.currency)}
          />
          <div className='full'>
            <TextField
              control={control}
              name='external_ref'
              label='付款单号或上游流水号'
              description='同一次充值请始终使用同一个单号。'
            />
          </div>
          <div className='full'>
            <TextareaField
              control={control}
              name='reason'
              label='备注（选填）'
            />
          </div>
        </>
      )}
    </FormDialog>
  )
}

export function UpstreamAdjustDialog({ account, onClose }: AccountDialogProps) {
  return (
    <FormDialog
      title='上游账户调账'
      description={`调整 ${account.name}（账户尾号 ${account.id.slice(-8)}）的余额。正数增加余额，负数减少余额。`}
      schema={adjustmentSchema}
      defaultValues={{
        currency: defaultUpstreamCurrency(account.balances),
        delta_decimal: '',
        external_ref: createReference('upstream-adjust'),
        allow_negative: false,
        reason: '',
      }}
      submitText='确认调账'
      destructive
      successText='上游账户已调账'
      refresh={balanceRefresh}
      onSubmit={(values) => upstreamApi.adjustAccount(account.id, values)}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField control={control} name='delta_decimal' label='调整金额' />
          <CurrencyField
            control={control}
            name='currency'
            label='币种'
            existingCodes={account.balances?.map((balance) => balance.currency)}
          />
          <div className='full'>
            <TextField
              control={control}
              name='external_ref'
              label='外部参考号'
              description='用于防止重复调账。'
            />
          </div>
          <div className='full'>
            <SwitchField
              control={control}
              name='allow_negative'
              label='允许余额为负'
            />
          </div>
          <div className='full'>
            <TextareaField control={control} name='reason' label='原因' />
          </div>
        </>
      )}
    </FormDialog>
  )
}
