import { z } from 'zod'
import { financeApi } from '@/api'
import { type Wallet } from '@/api/finance'
import { atomsToDecimal } from '@/lib/money'
import {
  amount,
  integer,
  optionalDateTime,
  optionalText,
  reasonSchema,
  referenceSchema,
} from '@/lib/validation'
import {
  FormDialog,
  MultiSelectField,
  NumberField,
  ReasonDialog,
  SelectField,
  SwitchField,
  TextField,
  TextareaField,
} from '@/components/form'
import { useModels } from '@/features/shared/entity-options'
import { createReference } from '@/features/shared/external-reference'
import {
  operationOptions,
  walletPolicyOptions,
} from '@/features/shared/options'

type WalletDialogProps = {
  accountId: string
  wallet: Wallet
  onClose: () => void
}

const walletRefresh = ['wallet', 'transactions', 'ledger-entries', 'summary']

const topUpSchema = z.object({
  amount_decimal: amount('金额'),
  external_ref: referenceSchema,
  reason: optionalText('备注', 500),
})

const grantSchema = topUpSchema.extend({
  priority: integer('优先级', 0, 10_000).optional(),
  expires_at: optionalDateTime,
  models: z.array(z.string()).max(1000, '最多选择 1000 个模型'),
  operations: z.array(z.string()),
})

const adjustmentSchema = z.object({
  delta_decimal: amount('调整金额', { allowNegative: true }),
  external_ref: referenceSchema,
  lot_kind: z.enum(['AUTO', 'CASH', 'GRANT']),
  force_debt: z.boolean(),
  reason: reasonSchema,
})

const creditSchema = z.object({
  credit_limit_decimal: amount('信用额度', { allowZero: true }),
  policy: z.enum(['GIFT_FIRST', 'CASH_FIRST', 'EARLIEST_EXPIRY']),
})

const lotKindOptions = [
  { value: 'AUTO', label: '不指定' },
  { value: 'CASH', label: '现金' },
  { value: 'GRANT', label: '赠金' },
]

const referenceHint = '用于防止重复入账。重试同一笔操作时请勿修改。'

export function TopUpDialog({ accountId, wallet, onClose }: WalletDialogProps) {
  return (
    <FormDialog
      title='现金充值'
      description='将资金计入客户钱包。'
      schema={topUpSchema}
      defaultValues={{
        amount_decimal: '',
        external_ref: createReference('topup'),
        reason: '',
      }}
      submitText='确认充值'
      successText='充值成功'
      refresh={walletRefresh}
      onSubmit={(values) => financeApi.topUp(accountId, values)}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField
            control={control}
            name='amount_decimal'
            label='金额'
            suffix={wallet.currency}
          />
          <TextField
            control={control}
            name='external_ref'
            label='外部参考号'
            description={referenceHint}
          />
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

export function GrantDialog({ accountId, wallet, onClose }: WalletDialogProps) {
  const models = useModels()
  return (
    <FormDialog
      title='发放赠金'
      description='可以设置有效期，并限制可用的模型和操作类型。'
      wide
      schema={grantSchema}
      defaultValues={{
        amount_decimal: '',
        external_ref: createReference('grant'),
        reason: '',
        priority: undefined,
        expires_at: '',
        models: [],
        operations: [],
      }}
      submitText='确认发放'
      successText='赠金已发放'
      refresh={walletRefresh}
      onSubmit={({ models: allowed, operations, ...values }) =>
        financeApi.grant(accountId, {
          ...values,
          ...(allowed.length > 0 ? { models: allowed } : {}),
          ...(operations.length > 0 ? { operations } : {}),
        })
      }
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField
            control={control}
            name='amount_decimal'
            label='金额'
            suffix={wallet.currency}
          />
          <TextField
            control={control}
            name='external_ref'
            label='外部参考号'
            description={referenceHint}
          />
          <NumberField
            control={control}
            name='priority'
            label='优先级（选填）'
          />
          <TextField
            control={control}
            name='expires_at'
            label='过期时间（选填）'
            type='datetime-local'
          />
          <MultiSelectField
            control={control}
            name='models'
            label='可用模型（不选则不限）'
            options={models.options}
            allowCustom
          />
          <MultiSelectField
            control={control}
            name='operations'
            label='可用操作（不选则不限）'
            options={operationOptions}
          />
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

export function WalletAdjustDialog({
  accountId,
  wallet,
  onClose,
}: WalletDialogProps) {
  return (
    <FormDialog
      title='钱包调账'
      description='正数增加余额，负数扣减余额。操作会写入账本，无法删除。'
      schema={adjustmentSchema}
      defaultValues={{
        delta_decimal: '',
        external_ref: createReference('adjust'),
        lot_kind: 'AUTO',
        force_debt: false,
        reason: '',
      }}
      submitText='确认调账'
      destructive
      successText='调账成功'
      refresh={walletRefresh}
      onSubmit={({ lot_kind, ...values }) =>
        financeApi.adjustWallet(accountId, {
          ...values,
          ...(lot_kind === 'AUTO' ? {} : { lot_kind }),
        })
      }
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField
            control={control}
            name='delta_decimal'
            label='调整金额'
            suffix={wallet.currency}
          />
          <TextField
            control={control}
            name='external_ref'
            label='外部参考号'
            description={referenceHint}
          />
          <SelectField
            control={control}
            name='lot_kind'
            label='额度类型'
            options={lotKindOptions}
          />
          <SwitchField
            control={control}
            name='force_debt'
            label='允许产生欠款'
            description='提交 force_debt，余额不足时可能形成欠款。'
          />
          <div className='full'>
            <TextareaField control={control} name='reason' label='原因' />
          </div>
        </>
      )}
    </FormDialog>
  )
}

export function FreezeDialog({
  accountId,
  wallet,
  onClose,
}: WalletDialogProps) {
  const frozen = !wallet.manual_frozen
  return (
    <ReasonDialog
      title={frozen ? '冻结钱包' : '解除人工冻结'}
      description={
        frozen
          ? '冻结后，该钱包无法支付新请求。'
          : '仅解除人工冻结，不会解除欠款或争议等其他限制。'
      }
      submitText={frozen ? '冻结' : '解除冻结'}
      destructive={frozen}
      successText={frozen ? '钱包已冻结' : '已解除人工冻结'}
      refresh={walletRefresh}
      onSubmit={(reason) =>
        financeApi.freezeWallet(accountId, { frozen, reason })
      }
      onClose={onClose}
    />
  )
}

export function CreditDialog({
  accountId,
  wallet,
  onClose,
}: WalletDialogProps) {
  return (
    <FormDialog
      title='信用额度与扣款顺序'
      description='如果信用策略已被其他人修改，提交会失败，请刷新后重试。'
      schema={creditSchema}
      defaultValues={{
        credit_limit_decimal: atomsToDecimal(wallet.credit_limit_atoms),
        policy: wallet.policy,
      }}
      successText='信用策略已更新'
      refresh={walletRefresh}
      onSubmit={(values) =>
        financeApi.setCreditPolicy(accountId, {
          ...values,
          expected_version: wallet.credit_policy_version,
        })
      }
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField
            control={control}
            name='credit_limit_decimal'
            label='信用额度'
            suffix={wallet.currency}
          />
          <SelectField
            control={control}
            name='policy'
            label='扣款顺序'
            options={walletPolicyOptions}
          />
        </>
      )}
    </FormDialog>
  )
}
