import { useState } from 'react'
import { z } from 'zod'
import { parityApi } from '@/api'
import { type ReconciliationCase, type SupplierHold } from '@/api/finance'
import { decimalToAtoms } from '@/lib/money'
import { rowsToQuantities, usageRowsSchema } from '@/lib/pricing'
import { receiptRejectionMessage } from '@/lib/status'
import {
  amount,
  currencySchema,
  reasonSchema,
  requiredText,
  uuidSchema,
} from '@/lib/validation'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Amount } from '@/components/display/amount'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import {
  FormDialog,
  SelectField,
  TextField,
  TextareaField,
  UsageField,
} from '@/components/form'
import { CurrencyField } from '@/features/shared/currency-select'
import {
  BillingAccountName,
  ChannelName,
  UpstreamAccountName,
} from '@/features/shared/entity-name'

const providerIdPattern = /^[A-Za-z0-9._:/-]{1,256}$/

const submitSchema = z
  .object({
    request_id: uuidSchema,
    attempt_id: uuidSchema,
    account_id: uuidSchema,
    channel_id: uuidSchema,
    currency: currencySchema,
    provider_request_id: z.string().trim(),
    evidence_ref: requiredText('凭证编号', 512),
    match_reason: z.string().trim().max(500, '匹配说明最多 500 个字符'),
    verdict: z.enum(['FINAL', 'NOT_EXECUTED']),
    supplier_cost: z.string().trim(),
    customer_usage: usageRowsSchema,
  })
  .superRefine((value, ctx) => {
    if (value.verdict === 'FINAL') {
      if (!providerIdPattern.test(value.provider_request_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['provider_request_id'],
          message: '请填写合法的上游请求 ID',
        })
      }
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
    } else if (
      value.provider_request_id &&
      !providerIdPattern.test(value.provider_request_id)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['provider_request_id'],
        message: '上游请求 ID 包含非法字符',
      })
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
  { value: 'FINAL', label: '已执行并确认上游成本' },
  { value: 'NOT_EXECUTED', label: '未执行，可释放预扣' },
]

const reviewActionOptions = [
  { value: 'RESUME', label: '通过并恢复结算' },
  { value: 'DISMISS', label: '驳回该凭证' },
]

function pickDefaultHold(
  holds: readonly SupplierHold[] | null | undefined
): SupplierHold | undefined {
  if (!holds || holds.length === 0) return undefined
  return (
    holds.find((h) => h.state === 'UNKNOWN' || h.state === 'HELD') ??
    holds.find((h) => h.overrun?.state === 'PENDING') ??
    holds[0]
  )
}

function attemptOptionLabel(hold: SupplierHold, index: number) {
  const account = hold.account_name ?? hold.account_id.slice(0, 8)
  const channel = hold.channel_name ?? hold.channel_id.slice(0, 8)
  const stateLabel =
    hold.state === 'UNKNOWN'
      ? '待对账'
      : hold.state === 'HELD'
        ? '预扣中'
        : hold.state === 'SETTLED'
          ? '已结算'
          : hold.state === 'RELEASED'
            ? '已释放'
            : hold.state
  return `#${index + 1} · ${account} / ${channel} · ${hold.currency} · ${stateLabel}（${hold.attempt_id.slice(0, 8)}）`
}

export function SubmitReceiptDialog({
  item,
  onClose,
}: {
  item?: ReconciliationCase
  onClose: () => void
}) {
  const holds = item?.supplier_holds ?? []
  const initialHold = pickDefaultHold(holds)
  const [selectedAttemptId, setSelectedAttemptId] = useState(
    initialHold?.attempt_id ?? ''
  )
  const selectedHold =
    holds.find((h) => h.attempt_id === selectedAttemptId) ?? initialHold

  return (
    <FormDialog
      title='登记对账凭证'
      description='提交供应商账单回执，系统将按回执结论自动完成上游结算或释放预扣。'
      wide
      schema={submitSchema}
      defaultValues={{
        request_id: item?.request_id ?? '',
        attempt_id: initialHold?.attempt_id ?? '',
        account_id: initialHold?.account_id ?? '',
        channel_id: initialHold?.channel_id ?? '',
        currency: initialHold?.currency ?? '',
        provider_request_id: initialHold?.provider_request_id ?? '',
        evidence_ref: '',
        match_reason: '',
        verdict: 'FINAL',
        supplier_cost: '',
        customer_usage: [],
      }}
      submitText='提交凭证'
      successText='对账凭证已提交'
      refresh={[
        'reconciliation-cases',
        'overview-action-items',
        'request',
        'holds',
        'conservation',
        'supplier-statement',
      ]}
      onSubmit={async (values) => {
        const providerRequestId =
          values.provider_request_id ||
          `not-executed:${values.attempt_id.toLowerCase()}`
        const base = {
          request_id: values.request_id,
          attempt_id: values.attempt_id,
          account_id: values.account_id,
          channel_id: values.channel_id,
          currency: values.currency,
          provider_request_id: providerRequestId,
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
          (entry) => entry.attempt_id === receipt.attempt_id
        )
        if (result?.status === 'accepted' || result?.status === 'replayed')
          return response
        throw new Error(
          result
            ? receiptRejectionMessage(result.status)
            : '无法确认对账凭证的处理结果'
        )
      }}
      onClose={onClose}
    >
      {({ control, watch, setValue }) => {
        const verdict = watch('verdict')
        const missingProviderId = !selectedHold?.provider_request_id
        return (
          <>
            {item && holds.length > 0 && (
              <div className='full space-y-3 rounded-lg border bg-muted/30 p-3'>
                {holds.length > 1 && (
                  <div className='grid gap-1.5'>
                    <Label htmlFor='receipt-attempt-select'>
                      选择要对账的上游调用（共 {holds.length} 次尝试）
                    </Label>
                    <Select
                      value={selectedHold?.attempt_id ?? ''}
                      onValueChange={(nextId) => {
                        setSelectedAttemptId(nextId)
                        const next = holds.find((h) => h.attempt_id === nextId)
                        if (!next) return
                        setValue('attempt_id', next.attempt_id, {
                          shouldValidate: true,
                        })
                        setValue('account_id', next.account_id, {
                          shouldValidate: true,
                        })
                        setValue('channel_id', next.channel_id, {
                          shouldValidate: true,
                        })
                        setValue('currency', next.currency, {
                          shouldValidate: true,
                        })
                        setValue(
                          'provider_request_id',
                          next.provider_request_id ?? '',
                          { shouldValidate: true }
                        )
                      }}
                    >
                      <SelectTrigger id='receipt-attempt-select'>
                        <SelectValue placeholder='选择上游调用' />
                      </SelectTrigger>
                      <SelectContent>
                        {holds.map((hold, idx) => (
                          <SelectItem
                            key={hold.attempt_id}
                            value={hold.attempt_id}
                          >
                            {attemptOptionLabel(hold, idx)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                {selectedHold && (
                  <DetailList
                    className='sm:grid-cols-3'
                    items={[
                      {
                        label: '计费账户',
                        value: (
                          <BillingAccountName
                            id={item.billing_account_id}
                            name={item.billing_account_name}
                            currency={item.currency}
                          />
                        ),
                      },
                      {
                        label: '上游账户',
                        value: selectedHold.account_name ?? (
                          <UpstreamAccountName id={selectedHold.account_id} />
                        ),
                      },
                      {
                        label: '命中渠道',
                        value: selectedHold.channel_name ?? (
                          <ChannelName id={selectedHold.channel_id} />
                        ),
                      },
                      {
                        label: '上游预扣',
                        value: (
                          <Amount
                            atoms={selectedHold.held_atoms}
                            currency={selectedHold.currency}
                          />
                        ),
                      },
                      {
                        label: '调用状态',
                        value: (
                          <StatusBadge
                            domain='hold'
                            value={selectedHold.state}
                          />
                        ),
                      },
                      { label: '模型', value: item.model },
                    ]}
                  />
                )}
              </div>
            )}
            <SelectField
              control={control}
              name='verdict'
              label='回执结论'
              options={verdictOptions}
            />
            <TextField
              control={control}
              name='evidence_ref'
              label='凭证编号'
              placeholder='例如供应商账单号或工单号'
            />
            {verdict === 'FINAL' && (
              <TextField
                control={control}
                name='supplier_cost'
                label='上游成本金额'
                suffix={watch('currency') || undefined}
                description='按供应商账单上的原币种金额填写，可以为 0。'
              />
            )}
            <TextField
              control={control}
              name='provider_request_id'
              label='上游请求 ID'
              description={
                verdict === 'NOT_EXECUTED'
                  ? '选填；未填写时系统会自动生成占位标识，请在下方填写核实说明。'
                  : '供应商账单或响应头中的请求标识。'
              }
            />
            {verdict === 'FINAL' && (
              <div className='full'>
                <UsageField
                  control={control}
                  name='customer_usage'
                  label='客户用量（选填，用于同步完成客户结算）'
                />
              </div>
            )}
            <div className='full'>
              <TextareaField
                control={control}
                name='match_reason'
                label={
                  missingProviderId
                    ? '匹配说明（上游未记录请求 ID 时必填）'
                    : '匹配说明（选填）'
                }
                description='说明该凭证如何与本次请求核对一致（如时间窗口、账单行号、客服确认记录）。'
              />
            </div>
            {item && holds.length > 0 ? (
              <details className='full rounded-md border p-3'>
                <summary className='cursor-pointer text-xs font-medium text-muted-foreground'>
                  查看或修改底层标识字段（已自动预填）
                </summary>
                <div className='mt-3 grid gap-4 sm:grid-cols-2'>
                  <TextField
                    control={control}
                    name='request_id'
                    label='请求 ID'
                  />
                  <TextField
                    control={control}
                    name='attempt_id'
                    label='上游调用 ID'
                  />
                  <TextField
                    control={control}
                    name='account_id'
                    label='上游账户 ID'
                  />
                  <TextField
                    control={control}
                    name='channel_id'
                    label='渠道 ID'
                  />
                  <CurrencyField
                    control={control}
                    name='currency'
                    label='上游币种'
                    existingCodes={holds.map((hold) => hold.currency)}
                  />
                </div>
              </details>
            ) : (
              <>
                <TextField
                  control={control}
                  name='request_id'
                  label='请求 ID'
                />
                <TextField
                  control={control}
                  name='attempt_id'
                  label='上游调用 ID'
                />
                <TextField
                  control={control}
                  name='account_id'
                  label='上游账户 ID'
                />
                <TextField
                  control={control}
                  name='channel_id'
                  label='渠道 ID'
                />
                <CurrencyField
                  control={control}
                  name='currency'
                  label='上游币种'
                />
              </>
            )}
          </>
        )
      }}
    </FormDialog>
  )
}

export function ReviewReceiptDialog({
  attemptId = '',
  item,
  onClose,
}: {
  attemptId?: string
  item?: ReconciliationCase
  onClose: () => void
}) {
  const reviewReceipts =
    item?.receipts.filter((receipt) => receipt.state === 'REVIEW') ?? []
  const initialAttemptId = attemptId || reviewReceipts[0]?.attempt_id || ''
  const [selectedAttemptId, setSelectedAttemptId] = useState(initialAttemptId)
  const selectedReceipt = reviewReceipts.find(
    (receipt) => receipt.attempt_id === selectedAttemptId
  )

  return (
    <FormDialog
      title='复核对账凭证'
      description='对因校验冲突或用量不足进入待复核的凭证，做出「通过并恢复结算」或「驳回」决定。'
      wide
      schema={reviewSchema}
      defaultValues={{
        attempt_id: initialAttemptId,
        action: 'RESUME',
        review_evidence_ref: '',
        reason: '',
        customer_usage: [],
      }}
      submitText='提交复核'
      successText='对账凭证复核已提交'
      refresh={[
        'reconciliation-cases',
        'overview-action-items',
        'request',
        'holds',
        'conservation',
      ]}
      onSubmit={(values) =>
        parityApi.reviewReconciliationReceipt(values.attempt_id, {
          action: values.action,
          review_evidence_ref: values.review_evidence_ref,
          reason: values.reason,
          ...(values.action === 'RESUME' && values.customer_usage.length > 0
            ? { customer_usage: rowsToQuantities(values.customer_usage) }
            : {}),
        })
      }
      onClose={onClose}
    >
      {({ control, watch, setValue }) => (
        <>
          {reviewReceipts.length > 0 && (
            <div className='full space-y-2 rounded-lg border bg-muted/30 p-3'>
              {reviewReceipts.length > 1 && (
                <div className='grid gap-1.5'>
                  <Label htmlFor='review-receipt-select'>选择待复核凭证</Label>
                  <Select
                    value={selectedAttemptId}
                    onValueChange={(nextId) => {
                      setSelectedAttemptId(nextId)
                      setValue('attempt_id', nextId, { shouldValidate: true })
                    }}
                  >
                    <SelectTrigger id='review-receipt-select'>
                      <SelectValue placeholder='选择凭证' />
                    </SelectTrigger>
                    <SelectContent>
                      {reviewReceipts.map((receipt) => (
                        <SelectItem
                          key={receipt.attempt_id}
                          value={receipt.attempt_id}
                        >
                          {receipt.evidence_ref}（
                          {receipt.attempt_id.slice(0, 8)}）
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {selectedReceipt && (
                <DetailList
                  className='sm:grid-cols-3'
                  items={[
                    {
                      label: '原凭证编号',
                      value: selectedReceipt.evidence_ref,
                    },
                    {
                      label: '当前状态',
                      value: (
                        <StatusBadge
                          domain='receipt'
                          value={selectedReceipt.state}
                        />
                      ),
                    },
                    {
                      label: '挂起原因',
                      value: selectedReceipt.result ?? '待人工确认',
                    },
                  ]}
                />
              )}
            </div>
          )}
          <TextField
            control={control}
            name='attempt_id'
            label='上游调用 ID'
            disabled={reviewReceipts.length === 1}
          />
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
              placeholder='例如复核工单号或二次核对账单编号'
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
