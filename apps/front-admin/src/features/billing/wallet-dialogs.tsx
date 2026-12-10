import { z } from 'zod'
import { financeApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import { type Wallet } from '@/api/finance'
import {
  atomsToDecimal,
  billingUnitLabel,
  formatAtoms,
  isValidAmount,
} from '@/lib/money'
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
  optionLabel,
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

const creditSchema = z
  .object({
    credit_limit_mode: z.enum(['INHERIT', 'CUSTOM']),
    credit_limit_decimal: z.string().trim(),
    wallet_policy_mode: z.enum(['INHERIT', 'CUSTOM']),
    policy: z.enum(['GIFT_FIRST', 'CASH_FIRST', 'EARLIEST_EXPIRY']),
  })
  .superRefine((value, ctx) => {
    if (value.credit_limit_mode === 'CUSTOM') {
      if (!value.credit_limit_decimal) {
        ctx.addIssue({
          code: 'custom',
          path: ['credit_limit_decimal'],
          message: '请填写信用额度',
        })
      } else if (
        !isValidAmount(value.credit_limit_decimal, { allowZero: true })
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['credit_limit_decimal'],
          message: '信用额度格式不正确：最多 18 位小数，不能为负数',
        })
      }
    }
  })

const reconcileCreditSchema = z.object({
  resolution: z.enum(['ADOPT_GATEWAY_AS_CUSTOM', 'FORCE_INHERIT_DEFAULT']),
  reason: optionalText('备注', 500),
})

const modeSelectOptions = [
  { value: 'INHERIT', label: '跟随平台默认' },
  { value: 'CUSTOM', label: '个人单独配置' },
]

const reconcileOptions = [
  {
    value: 'ADOPT_GATEWAY_AS_CUSTOM',
    label: '采纳网关当前值为个人配置（不改变当前额度与扣款顺序）',
  },
  {
    value: 'FORCE_INHERIT_DEFAULT',
    label: '强制恢复跟随平台默认（以当前币种平台默认覆盖网关值）',
  },
]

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
            suffix={billingUnitLabel(wallet.currency)}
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
  const points = wallet.currency === SERVICE_POINTS
  return (
    <FormDialog
      title={points ? '发放赠送积分' : '发放赠金'}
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
      successText={points ? '赠送积分已发放' : '赠金已发放'}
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
            suffix={billingUnitLabel(wallet.currency)}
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
  const points = wallet.currency === SERVICE_POINTS
  return (
    <FormDialog
      title='钱包调账'
      description={
        points
          ? '积分钱包只支持调减。补偿客户请发放赠送积分。'
          : '正数增加余额，负数扣减余额。操作会写入账本，无法删除。'
      }
      schema={adjustmentSchema.refine(
        ({ delta_decimal }) => !points || delta_decimal.trim().startsWith('-'),
        { path: ['delta_decimal'], message: '积分钱包调账金额必须为负数' }
      )}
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
            suffix={billingUnitLabel(wallet.currency)}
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
            options={
              points
                ? [
                    { value: 'AUTO', label: '不指定' },
                    { value: 'CASH', label: '付费积分' },
                    { value: 'GRANT', label: '赠送积分' },
                  ]
                : lotKindOptions
            }
          />
          {!points && (
            <SwitchField
              control={control}
              name='force_debt'
              label='允许产生欠款'
              description='提交 force_debt，余额不足时可能形成欠款。'
            />
          )}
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
  const isEnterprise = Boolean(wallet.enterprise_managed)
  const defaultLimitLabel = `${formatAtoms(wallet.platform_default_credit_limit_atoms ?? '0')} ${wallet.currency}`
  const defaultPolicyLabel = optionLabel(
    walletPolicyOptions,
    wallet.platform_default_wallet_policy ?? 'GIFT_FIRST'
  )

  return (
    <FormDialog
      title={isEnterprise ? '扣款顺序设置' : '信用额度与扣款顺序'}
      description={
        isEnterprise
          ? '企业账户不支持授信额度，仅配置多批次扣款顺序（可跟随平台默认或单独配置）。'
          : '信用额度仅在目标模型有可用余额且钱包无欠款时作为预扣缓冲生效（禁止 0 余额纯授信）。额度与扣款顺序可分别选择“跟随平台默认”或“个人单独配置”；如果策略已被其他人修改，请刷新后重试。'
      }
      schema={creditSchema}
      defaultValues={{
        credit_limit_mode: isEnterprise
          ? 'INHERIT'
          : (wallet.credit_limit_mode ?? 'INHERIT'),
        credit_limit_decimal: atomsToDecimal(wallet.credit_limit_atoms),
        wallet_policy_mode: wallet.wallet_policy_mode ?? 'INHERIT',
        policy: wallet.policy,
      }}
      successText='信用策略已更新'
      refresh={[...walletRefresh, 'credit-defaults']}
      onSubmit={(values) => {
        const limitMode = isEnterprise ? 'INHERIT' : values.credit_limit_mode
        return financeApi.setCreditPolicy(accountId, {
          expected_version: wallet.credit_policy_version,
          credit_limit_mode: limitMode,
          ...(limitMode === 'CUSTOM'
            ? { credit_limit_decimal: values.credit_limit_decimal }
            : {}),
          wallet_policy_mode: values.wallet_policy_mode,
          ...(values.wallet_policy_mode === 'CUSTOM'
            ? { policy: values.policy }
            : {}),
        })
      }}
      onClose={onClose}
    >
      {({ control, watch }) => {
        const limitMode = watch('credit_limit_mode')
        const policyMode = watch('wallet_policy_mode')
        return (
          <>
            <SelectField
              control={control}
              name='credit_limit_mode'
              label='信用额度来源'
              options={modeSelectOptions}
              disabled={isEnterprise}
              description={
                isEnterprise
                  ? '企业账户不支持平台默认授信或个人授信额度，固定为 0。'
                  : `当前 ${wallet.currency} 平台默认额度：${defaultLimitLabel}`
              }
            />
            {!isEnterprise && limitMode === 'CUSTOM' && (
              <TextField
                control={control}
                name='credit_limit_decimal'
                label='个人信用额度'
                suffix={billingUnitLabel(wallet.currency)}
                description='可填写 0 表示显式禁用该账户授信，即使平台调高默认额度也不会覆盖。'
              />
            )}
            <SelectField
              control={control}
              name='wallet_policy_mode'
              label='扣款顺序来源'
              options={modeSelectOptions}
              description={`当前 ${wallet.currency} 平台默认顺序：${defaultPolicyLabel}`}
            />
            {policyMode === 'CUSTOM' && (
              <SelectField
                control={control}
                name='policy'
                label='个人扣款顺序'
                options={walletPolicyOptions}
              />
            )}
          </>
        )
      }}
    </FormDialog>
  )
}

export function ReconcileCreditDialog({
  accountId,
  wallet,
  onClose,
}: WalletDialogProps) {
  const enterpriseNonZero =
    Boolean(wallet.enterprise_managed) &&
    BigInt(wallet.credit_limit_atoms || '0') > 0n
  const options = enterpriseNonZero
    ? reconcileOptions.filter((opt) => opt.value === 'FORCE_INHERIT_DEFAULT')
    : reconcileOptions

  return (
    <FormDialog
      title='处理信用策略同步冲突'
      description={
        enterpriseNonZero
          ? '企业账户在网关存在非零授信额度，不能采纳为个人配置，请强制恢复平台默认（信用额度归零）。'
          : `网关当前值可能已被外部直接修改（状态：${wallet.credit_sync_status ?? 'CONFLICT'}）。请选择处理方案以恢复同步。`
      }
      schema={reconcileCreditSchema}
      defaultValues={{
        resolution: enterpriseNonZero
          ? 'FORCE_INHERIT_DEFAULT'
          : 'ADOPT_GATEWAY_AS_CUSTOM',
        reason: '',
      }}
      submitText='确认处理'
      successText='信用策略冲突已处理'
      refresh={[...walletRefresh, 'credit-defaults']}
      onSubmit={(values) =>
        financeApi.reconcileCreditPolicy(accountId, {
          resolution: values.resolution,
          ...(values.reason ? { reason: values.reason } : {}),
        })
      }
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <div className='full'>
            <SelectField
              control={control}
              name='resolution'
              label='处理方案'
              options={options}
            />
          </div>
          <div className='full'>
            <TextareaField
              control={control}
              name='reason'
              label='原因（选填）'
            />
          </div>
        </>
      )}
    </FormDialog>
  )
}
