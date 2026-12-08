import { z } from 'zod'
import { parityApi } from '@/api'
import { type ReconciliationCase } from '@/api/finance'
import { decimalToAtoms } from '@/lib/money'
import { rowsToQuantities, usageRowsSchema } from '@/lib/pricing'
import {
  amount,
  currencySchema,
  reasonSchema,
  requiredText,
  uuidSchema,
} from '@/lib/validation'
import {
  FormDialog,
  SelectField,
  TextField,
  TextareaField,
  UsageField,
} from '@/components/form'
import { CurrencyField } from '@/features/shared/currency-select'

const submitSchema = z
  .object({
    request_id: uuidSchema,
    attempt_id: uuidSchema,
    account_id: uuidSchema,
    channel_id: uuidSchema,
    currency: currencySchema,
    provider_request_id: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._:/-]{1,256}$/, '请填写合法的上游请求 ID'),
    evidence_ref: requiredText('凭证编号', 512),
    match_reason: z.string().trim().max(500, '匹配说明最多 500 个字符'),
    verdict: z.enum(['FINAL', 'NOT_EXECUTED']),
    supplier_cost: z.string().trim(),
    customer_usage: usageRowsSchema,
  })
  .superRefine((value, ctx) => {
    if (value.verdict === 'FINAL') {
      const check = amount('上游成本', { allowZero: true }).safeParse(
        value.supplier_cost
      )
      if (!check.success) {
        ctx.addIssue({
          code: 'custom',
          path: ['supplier_cost'],
          message: check.error.issues[0]?.message ?? '请填写合法的上游成本',
        })
      }
    }
  })

const reviewSchema = z.object({
  attempt_id: uuidSchema,
  action: z.enum(['RESUME', 'DISMISS']),
  review_evidence_ref: requiredText('复核凭证编号', 512),
  reason: reasonSchema,
  customer_usage: usageRowsSchema,
})

const verdictOptions = [
  { value: 'FINAL', label: '已执行并确认成本（FINAL）' },
  { value: 'NOT_EXECUTED', label: '未执行，可释放（NOT_EXECUTED）' },
]

const reviewActionOptions = [
  { value: 'RESUME', label: '通过并恢复结算（RESUME）' },
  { value: 'DISMISS', label: '驳回凭证（DISMISS）' },
]

export function SubmitReceiptDialog({
  item,
  onClose,
}: {
  item?: ReconciliationCase
  onClose: () => void
}) {
  const firstHold = item?.supplier_holds?.[0]
  return (
    <FormDialog
      title='登记对账凭证'
      description='提交上游供应商账单回执，用于对账结算或释放预扣。'
      wide
      schema={submitSchema}
      defaultValues={{
        request_id: item?.request_id ?? '',
        attempt_id: firstHold?.attempt_id ?? '',
        account_id: firstHold?.account_id ?? '',
        channel_id: firstHold?.channel_id ?? '',
        currency: firstHold?.currency ?? '',
        provider_request_id: firstHold?.provider_request_id ?? '',
        evidence_ref: '',
        match_reason: '',
        verdict: 'FINAL',
        supplier_cost: '',
        customer_usage: [],
      }}
      submitText='提交凭证'
      successText='对账凭证已提交'
      refresh={['reconciliation-cases', 'request', 'holds', 'conservation']}
      onSubmit={async (values) => {
        const base = {
          request_id: values.request_id,
          attempt_id: values.attempt_id,
          account_id: values.account_id,
          channel_id: values.channel_id,
          currency: values.currency,
          provider_request_id: values.provider_request_id,
          evidence_ref: values.evidence_ref,
          ...(values.match_reason ? { match_reason: values.match_reason } : {}),
        }
        const receipt =
          values.verdict === 'NOT_EXECUTED'
            ? { ...base, verdict: 'NOT_EXECUTED' as const }
            : {
                ...base,
                verdict: 'FINAL' as const,
                supplier_cost_atoms: decimalToAtoms(values.supplier_cost, {
                  allowZero: true,
                }),
                ...(values.customer_usage.length > 0
                  ? { customer_usage: rowsToQuantities(values.customer_usage) }
                  : {}),
              }
        const response = await parityApi.submitReconciliationReceipt({
          receipts: [receipt],
        })
        const result = response.data.results?.find(
          (item) => item.attempt_id === receipt.attempt_id
        )
        if (result?.status === 'accepted' || result?.status === 'replayed')
          return response
        throw new Error(
          result
            ? `对账凭证被拒绝（${result.status}）`
            : '无法确认对账凭证的处理结果'
        )
      }}
      onClose={onClose}
    >
      {({ control, watch }) => (
        <>
          <TextField control={control} name='request_id' label='请求 ID' />
          <TextField control={control} name='attempt_id' label='上游调用 ID' />
          <TextField control={control} name='account_id' label='上游账户 ID' />
          <TextField control={control} name='channel_id' label='渠道 ID' />
          <CurrencyField
            control={control}
            name='currency'
            label='上游币种'
            existingCodes={item?.supplier_holds?.map((hold) => hold.currency)}
          />
          <TextField
            control={control}
            name='provider_request_id'
            label='上游请求 ID'
          />
          <TextField control={control} name='evidence_ref' label='凭证编号' />
          <SelectField
            control={control}
            name='verdict'
            label='回执结论'
            options={verdictOptions}
          />
          {watch('verdict') === 'FINAL' && (
            <>
              <TextField
                control={control}
                name='supplier_cost'
                label='上游成本金额'
              />
              <div className='full'>
                <UsageField
                  control={control}
                  name='customer_usage'
                  label='客户用量（选填）'
                />
              </div>
            </>
          )}
          <div className='full'>
            <TextareaField
              control={control}
              name='match_reason'
              label='匹配说明（选填）'
            />
          </div>
        </>
      )}
    </FormDialog>
  )
}

export function ReviewReceiptDialog({
  attemptId = '',
  onClose,
}: {
  attemptId?: string
  onClose: () => void
}) {
  return (
    <FormDialog
      title='复核对账凭证'
      description='对待复核的对账回执做出通过恢复（RESUME）或驳回（DISMISS）决定。'
      wide
      schema={reviewSchema}
      defaultValues={{
        attempt_id: attemptId,
        action: 'RESUME',
        review_evidence_ref: '',
        reason: '',
        customer_usage: [],
      }}
      submitText='提交复核'
      successText='对账凭证复核已提交'
      refresh={['reconciliation-cases', 'request', 'holds', 'conservation']}
      onSubmit={(values) =>
        parityApi.reviewReconciliationReceipt(values.attempt_id, {
          action: values.action,
          review_evidence_ref: values.review_evidence_ref,
          reason: values.reason,
          ...(values.customer_usage.length > 0
            ? { customer_usage: rowsToQuantities(values.customer_usage) }
            : {}),
        })
      }
      onClose={onClose}
    >
      {({ control, watch }) => (
        <>
          <TextField control={control} name='attempt_id' label='上游调用 ID' />
          <SelectField
            control={control}
            name='action'
            label='复核决定'
            options={reviewActionOptions}
          />
          <div className='full'>
            <TextField
              control={control}
              name='review_evidence_ref'
              label='复核凭证编号'
            />
          </div>
          {watch('action') === 'RESUME' && (
            <div className='full'>
              <UsageField
                control={control}
                name='customer_usage'
                label='修正客户用量（选填）'
              />
            </div>
          )}
          <div className='full'>
            <TextareaField control={control} name='reason' label='复核原因' />
          </div>
        </>
      )}
    </FormDialog>
  )
}
