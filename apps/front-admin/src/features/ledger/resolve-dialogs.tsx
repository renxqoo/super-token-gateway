import { z } from 'zod'
import { financeApi } from '@/api'
import { type Hold, type SupplierHold } from '@/api/finance'
import { atomsToDecimal, decimalToAtoms } from '@/lib/money'
import { rowsToQuantities, usageRowsSchema } from '@/lib/pricing'
import {
  amount,
  optionalUuid,
  reasonSchema,
  requiredText,
  uuidSchema,
} from '@/lib/validation'
import {
  ComboboxField,
  FormDialog,
  SelectField,
  TextField,
  TextareaField,
  UsageField,
} from '@/components/form'
import { usePricingTemplates } from '@/features/shared/entity-options'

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
  'conservation',
  'summary',
]

type ResolveRequestDialogProps = { hold: Hold; onClose: () => void }

export function ResolveRequestDialog({
  hold,
  onClose,
}: ResolveRequestDialogProps) {
  const customerPrices = usePricingTemplates('CUSTOMER')
  const supplierPrices = usePricingTemplates('SUPPLIER')
  return (
    <FormDialog
      title='处理请求'
      description='处理结果会写入账本，无法撤销。请先核对上游账单。价格版本必须与请求发生时一致。'
      wide
      schema={requestSchema}
      defaultValues={{
        action: 'RELEASE',
        billing_price_id: '',
        usage: [],
        supplier_cost: '',
        supplier_cost_version_id: '',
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
            ? { action: 'RELEASE', reason: values.reason }
            : {
                action: 'SETTLE',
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
          </div>
          {watch('action') === 'SETTLE' && (
            <>
              <ComboboxField
                control={control}
                name='billing_price_id'
                label='客户价格版本'
                description='如果模板后来更新过，请填写请求发生时的版本 ID。'
                options={customerPrices.priceOptions}
                loading={customerPrices.loading}
              />
              <TextField
                control={control}
                name='supplier_cost'
                label='上游成本'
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
                  description='仅当较早的预扣没有记录成本版本时才需要填写。'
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
  attempt: SupplierHold
  onClose: () => void
}

export function ConfirmSupplierOverrunDialog({
  requestId,
  attempt,
  overrun,
  onClose,
}: ResolveAttemptDialogProps & {
  overrun: NonNullable<SupplierHold['overrun']>
}) {
  const adjustmentRef = `supplier-overrun:${requestId}:${attempt.attempt_id}`
  return (
    <FormDialog
      title='复核供应商超额'
      description={
        '按供应商账单填写实际金额。有差额时先登记上游调账，外部参考号使用 ' +
        adjustmentRef +
        '。冲正时在参考号末尾加上不同的正整数序号（例如 :1）。'
      }
      schema={overrunSchema}
      defaultValues={{
        supplier_cost: atomsToDecimal(overrun.supplier_cost_atoms),
        evidence_ref: '',
        reason: '',
      }}
      submitText='确认复核'
      successText='供应商超额已复核'
      refresh={refresh}
      onSubmit={({ supplier_cost, ...values }) =>
        financeApi.resolveAttempt(requestId, attempt.attempt_id, {
          ...values,
          action: 'CONFIRM_OVERRUN',
          supplier_cost_atoms: toCostAtoms(supplier_cost),
        })
      }
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField
            control={control}
            name='supplier_cost'
            label='账单金额'
            suffix={attempt.currency}
          />
          <TextField control={control} name='evidence_ref' label='凭证编号' />
          <div className='full'>
            <TextareaField control={control} name='reason' label='原因' />
          </div>
        </>
      )}
    </FormDialog>
  )
}

export function ResolveAttemptDialog({
  requestId,
  attempt,
  onClose,
}: ResolveAttemptDialogProps) {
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
            ? { ...values, action }
            : {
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
