import { useState } from 'react'
import { z } from 'zod'
import { financeApi } from '@/api'
import { type Hold, type SupplierHold } from '@/api/finance'
import { atomsToDecimal, decimalToAtoms } from '@/lib/money'
import {
  quantitiesToRows,
  rowsToQuantities,
  usageRowsSchema,
} from '@/lib/pricing'
import {
  amount,
  optionalUuid,
  reasonSchema,
  requiredText,
  uuidSchema,
} from '@/lib/validation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import {
  ComboboxField,
  FormDialog,
  SelectField,
  SwitchField,
  TextField,
  TextareaField,
  UsageField,
} from '@/components/form'
import { usePricingTemplates } from '@/features/shared/entity-options'
import { decisionSequence } from './resolution'

const actionSchema = z.enum(['RELEASE', 'SETTLE'])
const costSchema = amount('上游成本', { allowZero: true })
const toCostAtoms = (value: string) =>
  decimalToAtoms(value, { allowZero: true })

function checkCost(
  value: { action: 'RELEASE' | 'SETTLE'; supplier_cost: string },
  ctx: z.RefinementCtx
) {
  if (value.action === 'RELEASE') return
  for (const { message } of costSchema.safeParse(value.supplier_cost).error
    ?.issues ?? [])
    ctx.addIssue({ code: 'custom', path: ['supplier_cost'], message })
}

const requestSchema = z
  .object({
    action: actionSchema,
    billing_price_id: z.string(),
    evidence_ref: z.string().optional(),
    scope: z.enum(['CUSTOMER', 'ALL']).optional(),
    usage: usageRowsSchema,
    supplier_cost: z.string().trim(),
    supplier_cost_version_id: optionalUuid,
    reason: reasonSchema,
  })
  .superRefine((value, ctx) => {
    checkCost(value, ctx)
    if (
      value.action === 'SETTLE' &&
      !uuidSchema.safeParse(value.billing_price_id).success
    )
      ctx.addIssue({
        code: 'custom',
        path: ['billing_price_id'],
        message: '请选择或填写客户价格版本',
      })
  })

const attemptSchema = z
  .object({
    action: actionSchema,
    supplier_cost: z.string().trim(),
    evidence_ref: requiredText('凭证编号', 512),
    reason: reasonSchema,
  })
  .superRefine(checkCost)

const overrunSchema = z.object({
  supplier_cost: costSchema,
  evidence_ref: requiredText('凭证编号', 512),
  auto_adjust: z.boolean(),
  allow_negative: z.boolean(),
  reason: reasonSchema,
})

const requestActions = [
  { value: 'RELEASE', label: '释放预扣，不收费' },
  { value: 'SETTLE', label: '按实际用量结算' },
]

const attemptActions = [
  { value: 'RELEASE', label: '未产生成本，释放预扣' },
  { value: 'SETTLE', label: '已产生成本，按金额结算' },
]

const refresh = [
  'request',
  'holds',
  'charges',
  'wallet',
  'ledger-entries',
  'reconciliation-cases',
  'overview-action-items',
  'conservation',
  'summary',
  'transactions',
  'upstream-accounts',
  'upstream-balances',
  'supplier-statement',
  'customer-statement',
]

type ResolveRequestDialogProps = { hold: Hold; onClose: () => void }

function useOperation(sequence: number | null | undefined) {
  const [operation] = useState(() =>
    sequence == null
      ? undefined
      : { operation_id: crypto.randomUUID(), expected_sequence: sequence }
  )
  return operation
}

function useDecision(hold: Hold) {
  const operation = useOperation(decisionSequence(hold))
  const enabled = Boolean(operation)
  return {
    enabled,
    metadata: (ref: string | undefined) =>
      enabled
        ? {
            ...operation,
            evidence_ref: requiredText('凭证编号', 512).parse(ref),
          }
        : {},
  }
}

const reportSchema = z.object({
  reason: reasonSchema,
  evidence_ref: z.string().optional(),
})

export function OpenDeliveryReviewDialog({
  hold,
  onClose,
}: ResolveRequestDialogProps) {
  const decision = useDecision(hold)
  return (
    <FormDialog
      title='发起交付复核'
      description='请填写工单编号和交付异常摘要，避免录入密钥或完整请求内容。提交后保留原账单，等待财务复核。'
      schema={reportSchema}
      defaultValues={{ reason: '' }}
      submitText='提交复核'
      successText='已登记交付复核'
      refresh={refresh}
      onClose={onClose}
      onSubmit={({ reason, evidence_ref }) =>
        financeApi.resolveRequest(hold.requestId, {
          ...decision.metadata(evidence_ref),
          action: 'OPEN_REVIEW',
          reason,
        })
      }
    >
      {({ control }) => (
        <>
          {decision.enabled && (
            <TextField control={control} name='evidence_ref' label='凭证编号' />
          )}
          <TextareaField control={control} name='reason' label='客户侧证据' />
        </>
      )}
    </FormDialog>
  )
}

const deliveryActions = [
  { value: 'CONFIRM_CHARGE', label: '确认保留原扣款' },
  { value: 'REFUND_REMAINDER', label: '退还剩余可退金额' },
]
const deliverySchema = z.object({
  evidence_ref: z.string().optional(),
  action: z.string().pipe(
    z.enum(['CONFIRM_CHARGE', 'REFUND_REMAINDER'], {
      error: '请选择处理方式',
    })
  ),
  reason: reasonSchema,
})

export function ResolveRequestDialog(props: ResolveRequestDialogProps) {
  const decision = useDecision(props.hold)
  if (props.hold.state !== 'SETTLED') return <ResolveHoldDialog {...props} />
  return (
    <FormDialog
      title='复核已扣款请求'
      description='请核对业务交付记录。退款会保留原始账单和供应商成本，已退金额不会重复退还。'
      schema={deliverySchema}
      defaultValues={{ action: '', reason: '' }}
      submitText='确认处理'
      destructive
      successText='交付复核已完成'
      refresh={refresh}
      onClose={props.onClose}
      onSubmit={(values) =>
        financeApi.resolveRequest(props.hold.requestId, {
          action: values.action,
          reason: values.reason,
          ...decision.metadata(values.evidence_ref),
        })
      }
    >
      {({ control }) => (
        <>
          <SelectField
            control={control}
            name='action'
            label='处理方式'
            options={deliveryActions}
          />
          {decision.enabled && (
            <TextField control={control} name='evidence_ref' label='凭证编号' />
          )}
          <TextareaField control={control} name='reason' label='原因' />
        </>
      )}
    </FormDialog>
  )
}

function ResolveHoldDialog({ hold, onClose }: ResolveRequestDialogProps) {
  const decision = useDecision(hold)
  const customerPrices = usePricingTemplates('CUSTOMER')
  const supplierPrices = usePricingTemplates('SUPPLIER')
  const latestAttempt = [...(hold.supplierHolds ?? [])]
    .reverse()
    .find((item) => item.state !== 'RELEASED')
  const matchedCustomerPriceId =
    latestAttempt?.customer_price_version_id ??
    latestAttempt?.customer_pricing_snapshot?.rate_card_id ??
    ''
  const matchedSupplierCostVersionId = latestAttempt?.cost_version_id ?? ''

  return (
    <FormDialog
      title='处理请求'
      description={
        hold.deliveryReview
          ? '先核对交付和供应商账单。释放仅解除客户预扣，供应商费用独立对账。'
          : '直接处理客户预扣并写入账本（不可撤销）。请先与供应商账单核对确认。'
      }
      wide
      schema={requestSchema}
      defaultValues={{
        action: 'RELEASE',
        billing_price_id: matchedCustomerPriceId,
        usage: quantitiesToRows(hold.deliveryReview?.usage),
        supplier_cost: latestAttempt?.resolution?.supplier_cost_atoms
          ? atomsToDecimal(latestAttempt.resolution.supplier_cost_atoms)
          : '',
        supplier_cost_version_id: matchedSupplierCostVersionId,
        reason: '',
      }}
      submitText='确认处理'
      destructive
      successText='请求已处理'
      refresh={refresh}
      onSubmit={(values) =>
        financeApi.resolveRequest(
          hold.requestId,
          values.action === 'RELEASE'
            ? {
                action: 'RELEASE',
                reason: values.reason,
                ...decision.metadata(values.evidence_ref),
                ...(decision.enabled
                  ? { scope: z.enum(['CUSTOMER', 'ALL']).parse(values.scope) }
                  : {}),
              }
            : {
                action: 'SETTLE',
                ...decision.metadata(values.evidence_ref),
                reason: values.reason,
                billing_price_id: values.billing_price_id,
                supplier_cost_atoms: toCostAtoms(values.supplier_cost),
                ...(values.usage.length > 0
                  ? { usage: rowsToQuantities(values.usage) }
                  : {}),
                ...(values.supplier_cost_version_id
                  ? {
                      supplier_cost_version_id: values.supplier_cost_version_id,
                    }
                  : {}),
              }
        )
      }
      onClose={onClose}
    >
      {({ control, watch }) => (
        <>
          <div className='full'>
            <SelectField
              control={control}
              name='action'
              label='处理方式'
              options={requestActions}
            />
            {decision.enabled && (
              <>
                <TextField
                  control={control}
                  name='evidence_ref'
                  label='凭证编号'
                />
                {watch('action') === 'RELEASE' && (
                  <SelectField
                    control={control}
                    name='scope'
                    label='释放范围'
                    options={[
                      {
                        value: 'CUSTOMER',
                        label: '只释放客户预扣，保留供应商对账',
                      },
                      {
                        value: 'ALL',
                        label: '全部释放，须证实所有尝试均未执行',
                      },
                    ]}
                  />
                )}
              </>
            )}
          </div>
          {watch('action') === 'SETTLE' && (
            <>
              <ComboboxField
                control={control}
                name='billing_price_id'
                label='客户价格版本'
                description={
                  matchedCustomerPriceId
                    ? '已自动匹配请求发生时的客户价格版本，通常无需修改。'
                    : '如果模板后来更新过，请填写请求发生时的版本 ID。'
                }
                options={customerPrices.priceOptions}
                loading={customerPrices.loading}
              />
              <TextField
                control={control}
                name='supplier_cost'
                label='上游成本'
                suffix={latestAttempt?.currency}
                description='按上游预扣的币种填写，可以为 0。'
              />
              <div className='full'>
                <UsageField
                  control={control}
                  name='usage'
                  label='用量'
                  description='按上游用量计费时必填。按输入字符计费时，必须填写 characters。'
                />
              </div>
              <div className='full'>
                <ComboboxField
                  control={control}
                  name='supplier_cost_version_id'
                  label='上游成本版本（选填）'
                  description={
                    matchedSupplierCostVersionId
                      ? '已自动匹配请求记录的成本版本。'
                      : '仅当较早的预扣没有记录成本版本时才需要填写。'
                  }
                  options={supplierPrices.priceOptions}
                  loading={supplierPrices.loading}
                  emptyLabel='不指定'
                />
              </div>
            </>
          )}
          <div className='full'>
            <TextareaField control={control} name='reason' label='原因' />
          </div>
        </>
      )}
    </FormDialog>
  )
}

type ResolveAttemptDialogProps = {
  requestId: string
  sequence: number | null | undefined
  attempt: SupplierHold
  onClose: () => void
}

function tryParseCostAtoms(raw: string): bigint | null {
  try {
    return BigInt(decimalToAtoms(raw, { allowZero: true }))
  } catch {
    return null
  }
}

export function ConfirmSupplierOverrunDialog({
  sequence,
  requestId,
  attempt,
  overrun,
  onClose,
}: ResolveAttemptDialogProps & {
  overrun: NonNullable<SupplierHold['overrun']>
}) {
  const operation = useOperation(sequence)
  const adjustmentRef = `supplier-overrun:${requestId.toLowerCase()}:${attempt.attempt_id.toLowerCase()}`
  const recordedAtoms = BigInt(overrun.supplier_cost_atoms)

  return (
    <FormDialog
      title='复核供应商超额'
      description='按供应商实际账单金额核对并确认超预扣成本。如账单与系统入账存在差额，开启自动同步调账后将由服务端在同一事务内原子完成差额调账与复核。'
      wide
      schema={overrunSchema}
      defaultValues={{
        supplier_cost: atomsToDecimal(overrun.supplier_cost_atoms),
        evidence_ref: '',
        auto_adjust: true,
        allow_negative: false,
        reason: '',
      }}
      submitText='确认复核'
      successText='供应商超额已复核'
      refresh={refresh}
      onSubmit={({ supplier_cost, auto_adjust, allow_negative, ...values }) => {
        const confirmedCostAtoms = toCostAtoms(supplier_cost)
        const targetDelta = recordedAtoms - BigInt(confirmedCostAtoms)
        return financeApi.resolveAttempt(requestId, attempt.attempt_id, {
          ...operation,
          ...values,
          action: 'CONFIRM_OVERRUN',
          supplier_cost_atoms: confirmedCostAtoms,
          ...(auto_adjust && targetDelta !== 0n
            ? {
                auto_adjust: true,
                ...(allow_negative ? { allow_negative: true } : {}),
              }
            : {}),
        })
      }}
      onClose={onClose}
    >
      {({ control, watch }) => {
        const billAtoms = tryParseCostAtoms(watch('supplier_cost'))
        const deltaAtoms = billAtoms === null ? null : recordedAtoms - billAtoms
        const hasDiff = deltaAtoms !== null && deltaAtoms !== 0n
        const autoAdjust = watch('auto_adjust')
        return (
          <>
            <div className='full rounded-lg border bg-muted/30 p-3'>
              <DetailList
                className='sm:grid-cols-4'
                items={[
                  {
                    label: '原始预扣',
                    value: (
                      <Amount
                        atoms={attempt.held_atoms}
                        currency={attempt.currency}
                      />
                    ),
                  },
                  {
                    label: '系统已入账成本',
                    value: (
                      <Amount
                        atoms={overrun.supplier_cost_atoms}
                        currency={attempt.currency}
                      />
                    ),
                  },
                  {
                    label: '超出预扣',
                    value: (
                      <Amount
                        atoms={overrun.excess_atoms}
                        currency={attempt.currency}
                      />
                    ),
                  },
                  {
                    label: '与账单差额',
                    value:
                      deltaAtoms === null ? (
                        '—'
                      ) : deltaAtoms === 0n ? (
                        <span className='text-emerald-600'>金额一致</span>
                      ) : (
                        <span className='font-medium text-amber-600'>
                          {deltaAtoms > 0n ? '调增余额 +' : '补扣余额 '}
                          <Amount
                            atoms={deltaAtoms.toString()}
                            currency={attempt.currency}
                          />
                        </span>
                      ),
                  },
                ]}
              />
            </div>

            <TextField
              control={control}
              name='supplier_cost'
              label='账单金额'
              suffix={attempt.currency}
            />
            <TextField
              control={control}
              name='evidence_ref'
              label='凭证编号'
              placeholder='例如供应商账单号或对账单号'
            />

            {hasDiff && (
              <div className='full space-y-3'>
                <Alert>
                  <AlertTitle>检测到账单差额，需要同步登记上游调账</AlertTitle>
                  <AlertDescription className='space-y-1.5'>
                    <p>
                      账单金额与系统入账相差{' '}
                      <strong>
                        <Amount
                          atoms={deltaAtoms.toString()}
                          currency={attempt.currency}
                        />
                      </strong>
                      （
                      {deltaAtoms > 0n
                        ? '系统多扣，将调增上游余额'
                        : '系统少扣，将调减上游余额'}
                      ）。
                    </p>
                    <div className='flex flex-wrap items-center gap-1 text-xs'>
                      <span>调账外部参考号前缀：</span>
                      <CopyableText value={adjustmentRef} />
                    </div>
                  </AlertDescription>
                </Alert>
                <SwitchField
                  control={control}
                  name='auto_adjust'
                  label='确认复核时自动登记上游差额调账（推荐）'
                />
                {autoAdjust && deltaAtoms < 0n && (
                  <SwitchField
                    control={control}
                    name='allow_negative'
                    label='若上游余额不足，允许调账后余额为负'
                  />
                )}
              </div>
            )}

            <div className='full'>
              <TextareaField control={control} name='reason' label='原因' />
            </div>
          </>
        )
      }}
    </FormDialog>
  )
}

export function ResolveAttemptDialog({
  sequence,
  requestId,
  attempt,
  onClose,
}: ResolveAttemptDialogProps) {
  const operation = useOperation(sequence)
  return (
    <FormDialog
      title='处理上游调用'
      description='只处理这次上游调用的预扣，结果会写入账本，无法撤销。请先取得上游凭证。'
      schema={attemptSchema}
      defaultValues={{
        action: 'RELEASE',
        supplier_cost: '',
        evidence_ref: '',
        reason: '',
      }}
      submitText='确认处理'
      destructive
      successText='上游调用已处理'
      refresh={refresh}
      onSubmit={({ action, supplier_cost, ...values }) =>
        financeApi.resolveAttempt(
          requestId,
          attempt.attempt_id,
          action === 'RELEASE'
            ? { ...operation, ...values, action }
            : {
                ...operation,
                ...values,
                action,
                supplier_cost_atoms: toCostAtoms(supplier_cost),
              }
        )
      }
      onClose={onClose}
    >
      {({ control, watch }) => (
        <>
          <div className='full'>
            <SelectField
              control={control}
              name='action'
              label='处理方式'
              options={attemptActions}
            />
          </div>
          {watch('action') === 'SETTLE' && (
            <div className='full'>
              <TextField
                control={control}
                name='supplier_cost'
                label='上游成本'
                suffix={attempt.currency}
              />
            </div>
          )}
          <div className='full'>
            <TextField
              control={control}
              name='evidence_ref'
              label='凭证编号'
              description='例如上游账单号或工单号。'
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
