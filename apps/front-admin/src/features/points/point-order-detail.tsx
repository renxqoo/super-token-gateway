import { useState } from 'react'
import { z } from 'zod'
import { type UseFormReturn } from 'react-hook-form'
import { useQuery } from '@tanstack/react-query'
import { pointPurchasesApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import { type WriteResult } from '@/api/http'
import type { PointOrderDetails, RefundReceipt } from '@/api/point-purchases'
import { formatDateTime, localInputToIso } from '@/lib/datetime'
import { formatMinorPrice } from '@/lib/money'
import { formatFxRate } from '@/lib/ratio'
import { requiredText } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ConfirmAction,
  FormDialog,
  SwitchField,
  TextField,
} from '@/components/form'
import { QueryContent } from '@/components/page/query-content'
import { CurrencyField } from '@/features/shared/currency-select'
import { useIntentId } from '@/features/shared/use-intent-id'
import {
  channelReference,
  currencyCode,
  minorAmount,
  requiredTime,
} from './payment-fields'
import { paymentDeviation, paymentDeviationLabels } from './point-rules'

const pointOrderKey = 'admin-point-order'
export const pointQueueKey = 'point-orders'
const refreshKeys = [
  pointOrderKey,
  pointQueueKey,
  'admin-point-attention',
  'admin-points-summary',
]

const holdReasons: Record<string, string> = {
  uncredited_refund_prepared:
    '已停止发放本订单积分，请按原支付交易退回后登记凭证',
  point_purchase_credit_blocked:
    'Gateway 已停止发放本订单积分，请重新确认准备退款',
  credit_reference_conflict:
    'Gateway 已有同号发放记录但内容不同，需人工核对账本，不能直接原路退款',
  wallet_balance_limit_exceeded:
    '积分钱包超出余额上限，调高上限后可重试入账，或原路退款',
  billing_unit_conflict: '订单账户不是积分账户，可原路退款',
}
const exceptionReasons: Record<string, string> = {
  payment_amount_mismatch: '金额或币种与报价不符',
  payment_outside_quote_window: '付款时间超出报价有效期',
  payment_duplicate: '订单已有付款，本笔为重复付款',
}

const receiptForm = z.object({
  payment_ref: channelReference('支付交易号'),
  payment_currency: currencyCode('实付币种'),
  payment_minor: minorAmount,
  paid_at: requiredTime,
})
const settlementForm = z.object({
  reference: requiredText('渠道结算凭证号', 200),
  currency: z.string().regex(/^[A-Z]{3,8}$/, '请选择到账币种'),
  net_minor: z.string().regex(/^(0|[1-9][0-9]{0,14})$/, '请填写非负整数'),
  fee_minor: z.string().regex(/^(0|[1-9][0-9]{0,14})$/, '请填写非负整数'),
  settled_at: requiredTime,
})
const refundForm = z.object({ refund_minor: minorAmount })
const refundOutcomeForm = z.object({
  provider_ref: channelReference('渠道处理凭证'),
  refund_minor: minorAmount,
  payment_currency: currencyCode('实际退款币种'),
  refunded_at: requiredTime,
})

const cancelForm = refundOutcomeForm.pick({ provider_ref: true })

function RefundReceiptDialog({
  title,
  description,
  currency,
  minor,
  successText,
  onSubmit,
  onClose,
}: {
  title: string
  description: string
  currency: string
  minor: string
  successText: string
  onSubmit: (receipt: RefundReceipt) => Promise<WriteResult<unknown>>
  onClose: () => void
}) {
  return (
    <FormDialog
      title={title}
      description={description}
      schema={refundOutcomeForm}
      defaultValues={{
        provider_ref: '',
        payment_currency: currency,
        refund_minor: minor,
        refunded_at: '',
      }}
      refresh={refreshKeys}
      successText={successText}
      onSubmit={onSubmit}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField
            control={control}
            name='provider_ref'
            label='渠道处理凭证'
          />
          <CurrencyField
            control={control}
            name='payment_currency'
            label='实际退款币种'
            existingCodes={[currency]}
          />
          <TextField
            control={control}
            name='refund_minor'
            label='实际退款金额（最小货币单位）'
            inputMode='numeric'
          />
          <TextField
            control={control}
            name='refunded_at'
            label='渠道退款时间'
            type='datetime-local'
          />
        </>
      )}
    </FormDialog>
  )
}

function RefundsPanel({ order }: { order: PointOrderDetails }) {
  const ids = useIntentId()
  const [creating, setCreating] = useState(false)
  const [resolving, setResolving] = useState<{
    refundId: string
    minor: string
    action: 'REFUND' | 'CANCEL'
  } | null>(null)
  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap items-center gap-2 text-sm'>
        <Button
          variant='outline'
          disabled={order.refund_in_progress || order.refundable_minor === '0'}
          onClick={() => {
            ids.reset()
            setCreating(true)
          }}
        >
          发起退款
        </Button>
        <span className='text-muted-foreground'>
          可退{' '}
          {formatMinorPrice(
            order.refundable_minor,
            order.payment_currency,
            order.payment_minor_digits
          )}
          {order.refund_deadline &&
            `，截止 ${formatDateTime(order.refund_deadline)}`}
        </span>
      </div>
      <ul className='divide-y'>
        {order.refunds.map((refund) => (
          <li
            key={refund.id}
            className='flex flex-wrap items-center gap-2 py-2 text-sm'
          >
            <StatusBadge domain='pointRefund' value={refund.state} />
            <span>
              {formatMinorPrice(
                refund.refund_minor,
                order.payment_currency,
                order.payment_minor_digits
              )}
            </span>
            <span className='text-muted-foreground'>
              付费{' '}
              <Amount atoms={refund.points_atoms} currency={SERVICE_POINTS} />
              {refund.bonus_points_atoms &&
                refund.bonus_points_atoms !== '0' && (
                  <>
                    {' '}
                    · 收回赠送{' '}
                    <Amount
                      atoms={refund.bonus_points_atoms}
                      currency={SERVICE_POINTS}
                    />
                  </>
                )}
            </span>
            {refund.state === 'READY' && (
              <>
                <Button
                  size='sm'
                  variant='outline'
                  onClick={() =>
                    setResolving({
                      refundId: refund.id,
                      action: 'REFUND',
                      minor: refund.refund_minor,
                    })
                  }
                >
                  确认已退款
                </Button>
                <Button
                  size='sm'
                  variant='outline'
                  onClick={() =>
                    setResolving({
                      refundId: refund.id,
                      action: 'CANCEL',
                      minor: refund.refund_minor,
                    })
                  }
                >
                  取消并恢复积分
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
      {creating && (
        <FormDialog
          title='发起积分订单退款'
          description='按未使用的付费积分计算可退金额。确认后锁定对应的付费积分，并按比例收回本订单未使用的赠送积分。'
          schema={refundForm}
          defaultValues={{ refund_minor: order.refundable_minor }}
          refresh={refreshKeys}
          successText='退款已锁定积分，等待渠道退款'
          pendingText='正在锁定积分'
          onSubmit={async (fields) => {
            const result = await pointPurchasesApi.beginRefund(order.id, {
              id: ids.idFor(fields),
              ...fields,
            })
            if (result.data.state === 'REJECTED')
              throw new Error(
                '订单剩余付费积分不足，本次退款已拒绝。请按最新可退金额重新发起。'
              )
            return result
          }}
          onClose={() => setCreating(false)}
        >
          {({ control }) => (
            <TextField
              control={control}
              name='refund_minor'
              label='原币退款金额（最小货币单位）'
              inputMode='numeric'
            />
          )}
        </FormDialog>
      )}
      {resolving?.action === 'REFUND' && (
        <RefundReceiptDialog
          title='确认原渠道退款'
          description='录入渠道已完成退款的凭证、金额和时间。'
          currency={order.payment_currency}
          minor={resolving.minor}
          successText='渠道退款已确认'
          onSubmit={(receipt) =>
            pointPurchasesApi.resolveRefund(order.id, resolving.refundId, {
              action: 'REFUND',
              ...receipt,
            })
          }
          onClose={() => setResolving(null)}
        />
      )}
      {resolving?.action === 'CANCEL' && (
        <FormDialog
          title='取消本次退款'
          description='确认渠道没有发生退款后，恢复锁定的付费与赠送积分。'
          schema={cancelForm}
          defaultValues={{ provider_ref: '' }}
          refresh={refreshKeys}
          successText='退款已取消，积分已恢复'
          pendingText='正在恢复积分'
          onSubmit={(fields) =>
            pointPurchasesApi.resolveRefund(order.id, resolving.refundId, {
              action: 'CANCEL',
              ...fields,
            })
          }
          onClose={() => setResolving(null)}
        >
          {({ control }) => (
            <TextField
              control={control}
              name='provider_ref'
              label='渠道处理凭证'
            />
          )}
        </FormDialog>
      )}
    </div>
  )
}

function PaymentReviewList({
  order,
  onRefund,
}: {
  order: PointOrderDetails
  onRefund: (target: { ref: string; currency: string; minor: string }) => void
}) {
  const [preparing, setPreparing] = useState(false)
  const prepared = order.credit_hold_reason === 'uncredited_refund_prepared'
  const holdRefundable =
    order.state === 'PAYMENT_REVIEW' &&
    order.payment_ref &&
    order.credit_hold_reason !== 'credit_reference_conflict'
  if (order.payment_exceptions.length === 0 && order.state !== 'PAYMENT_REVIEW')
    return null
  return (
    <ul className='space-y-2 rounded-md border p-3 text-sm'>
      {order.state === 'PAYMENT_REVIEW' && (
        <li className='flex flex-wrap items-center gap-2'>
          <span>
            入账暂停：
            {holdReasons[order.credit_hold_reason ?? ''] ??
              order.credit_hold_reason}
          </span>
          {holdRefundable && (
            <Button
              size='sm'
              variant='outline'
              onClick={() =>
                prepared
                  ? onRefund({
                      ref: order.payment_ref!,
                      currency: order.payment_currency,
                      minor: order.payment_minor,
                    })
                  : setPreparing(true)
              }
            >
              {prepared ? '登记原路退款' : '准备原路退款'}
            </Button>
          )}
          {holdRefundable && preparing && (
            <ConfirmAction
              title='准备原路退款'
              description='确认后将停止发放本订单积分。请等系统确认，再通过渠道原路退回并登记凭证。'
              confirmText='确认准备'
              successText='积分发放已停止，可以在渠道原路退款'
              refresh={refreshKeys}
              onConfirm={() =>
                pointPurchasesApi.prepareUncreditedRefund(
                  order.id,
                  order.payment_ref!
                )
              }
              onClose={() => setPreparing(false)}
            />
          )}
        </li>
      )}
      {order.payment_exceptions.map((item) => (
        <li
          key={item.payment_ref}
          className='flex flex-wrap items-center gap-2'
        >
          <CopyableText value={item.payment_ref} />
          <span>
            {exceptionReasons[item.reason] ?? item.reason} ·{' '}
            {formatMinorPrice(
              item.receipt.payment_minor,
              item.receipt.payment_currency,
              item.minor_digits
            )}{' '}
            · {item.refund_receipt ? '已原路退款' : '待退回'}
          </span>
          {!item.refund_receipt && (
            <Button
              size='sm'
              variant='outline'
              onClick={() =>
                onRefund({
                  ref: item.payment_ref,
                  currency: item.receipt.payment_currency,
                  minor: item.receipt.payment_minor,
                })
              }
            >
              登记原路退款
            </Button>
          )}
        </li>
      ))}
    </ul>
  )
}

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

function paymentSchema(order: PointOrderDetails) {
  return receiptForm
    .extend({ accept_exception: z.boolean() })
    .superRefine((values, ctx) => {
      const deviation = paymentDeviation(order, values)
      if (deviation && !values.accept_exception)
        ctx.addIssue({
          code: 'custom',
          path: ['accept_exception'],
          message: `${paymentDeviationLabels[deviation]}，请确认按异常付款保存`,
        })
    })
}

type PaymentSchema = ReturnType<typeof paymentSchema>

function PaymentFields({
  form,
  order,
}: {
  form: UseFormReturn<z.input<PaymentSchema>, unknown, z.output<PaymentSchema>>
  order: PointOrderDetails
}) {
  const [currency, minor, paidAt] = form.watch([
    'payment_currency',
    'payment_minor',
    'paid_at',
  ])
  const deviation = paymentDeviation(order, {
    payment_currency: currency,
    payment_minor: minor.trim(),
    paid_at: localInputToIso(paidAt) ?? order.created_at,
  })
  return (
    <>
      <TextField
        control={form.control}
        name='payment_ref'
        label='支付交易号'
        placeholder='wechat:4200001234'
      />
      <CurrencyField
        control={form.control}
        name='payment_currency'
        label='实付币种'
        existingCodes={[order.payment_currency]}
      />
      <TextField
        control={form.control}
        name='payment_minor'
        label='实付金额（最小货币单位）'
        inputMode='numeric'
      />
      <TextField
        control={form.control}
        name='paid_at'
        label={`渠道付款时间（${timeZone}）`}
        type='datetime-local'
      />
      {deviation && (
        <div className='full space-y-2 rounded-md border border-destructive/40 p-3 text-sm'>
          <p className='text-destructive'>
            {paymentDeviationLabels[deviation]}
            。保存后按异常付款归档，不会发放积分，只能原路退回；同一交易号之后不能再改登记内容。
          </p>
          <SwitchField
            control={form.control}
            name='accept_exception'
            label='确认按异常付款保存'
          />
        </div>
      )}
    </>
  )
}

function PaymentDialog({
  order,
  onClose,
}: {
  order: PointOrderDetails
  onClose: () => void
}) {
  const schema = paymentSchema(order)
  return (
    <FormDialog
      title={order.paid_at ? '登记重复付款' : '登记积分订单实付'}
      description={`报价 ${formatMinorPrice(order.payment_minor, order.payment_currency, order.payment_minor_digits)}，有效期 ${formatDateTime(order.created_at)} 至 ${formatDateTime(order.expires_at)}（${timeZone}）。按渠道回执填写交易号、实付币种、金额和付款时间，付款时间不能晚于当前时间 5 分钟以上。`}
      schema={schema}
      defaultValues={{
        payment_ref: '',
        payment_currency: order.payment_currency,
        payment_minor: order.payment_minor,
        paid_at: '',
        accept_exception: false,
      }}
      refresh={refreshKeys}
      successText='积分已入账'
      pendingText='付款已保存，入账结果以订单状态为准'
      onSubmit={({ accept_exception: _accepted, ...body }) =>
        pointPurchasesApi.confirm(order.id, body)
      }
      onClose={onClose}
    >
      {(form) => <PaymentFields form={form} order={order} />}
    </FormDialog>
  )
}

function creditRetry(order: PointOrderDetails) {
  if (
    order.bonus_credit_error &&
    order.bonus_credit_error !== 'credit_reference_conflict'
  )
    return {
      label: '重试发放赠送积分',
      successText: '赠送积分已发放',
      description:
        '确认已排除拒绝原因（如已调高钱包余额上限）后，按原外部编号和有效期重新发放赠送积分。发放成功前不能发起退款。',
    }
  if (
    order.state === 'PAYMENT_REVIEW' &&
    order.credit_hold_reason !== 'credit_reference_conflict' &&
    order.credit_hold_reason !== 'uncredited_refund_prepared' &&
    order.credit_hold_reason !== 'point_purchase_credit_blocked'
  )
    return {
      label: '重试入账',
      successText: '付费积分已入账，赠送积分结果以订单状态为准',
      description:
        '确认已排除暂停原因（如已调高钱包余额上限）后，重新发放本订单的付费与赠送积分。',
    }
  return null
}

function CreditRetryAction({ order }: { order: PointOrderDetails }) {
  const [open, setOpen] = useState(false)
  const retry = creditRetry(order)
  if (!retry) return null
  return (
    <>
      <Button variant='outline' onClick={() => setOpen(true)}>
        {retry.label}
      </Button>
      {open && (
        <ConfirmAction
          title={retry.label}
          description={retry.description}
          confirmText='重试'
          successText={retry.successText}
          pendingText='已提交重试，Gateway 暂无响应，入账结果以订单状态为准'
          refresh={refreshKeys}
          onConfirm={() => pointPurchasesApi.retryCredit(order.id)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function nextOrderStep(order: PointOrderDetails) {
  if (order.payment_exceptions.some((x) => !x.refund_receipt))
    return '有异常付款待核对，请查看付款记录并处理原路退回。'
  if (order.refund_in_progress) return '退款处理中，请核对退款记录和渠道回执。'
  if (order.credit_hold_reason && order.state !== 'REFUNDED')
    return '付款待核对，请检查渠道回执。'
  if (order.bonus_credit_error) return '赠送积分发放失败，请核对发放结果。'
  if (
    order.state === 'REFUNDED' ||
    (BigInt(order.refunded_minor) > 0n &&
      order.refunded_minor === order.payment_minor)
  )
    return '已全额退款'
  if (order.state === 'PENDING') return '等待付款，收到渠道回执后可登记实付。'
  if (order.state === 'EXPIRED')
    return '报价已过期，如已实付请核对渠道付款时间。'
  if (order.state === 'PAID') return '已收款，等待积分入账。'
  return order.settlement
    ? '渠道结算已登记'
    : '已完成积分入账，可核对渠道结算。'
}

function OrderTimeline({ order }: { order: PointOrderDetails }) {
  const events = [
    { at: order.created_at, label: '创建订单' },
    { at: order.paid_at, label: '登记付款' },
    { at: order.credited_at, label: '积分入账' },
    { at: order.settlement?.settled_at, label: '渠道结算' },
    {
      at: order.uncredited_refund?.refunded_at,
      label:
        '未入账付款已退回 · ' + (order.uncredited_refund?.provider_ref ?? ''),
    },
    ...order.refunds.flatMap((r) => [
      {
        at: r.created_at,
        label:
          '发起退款 · ' +
          formatMinorPrice(
            r.refund_minor,
            order.payment_currency,
            order.payment_minor_digits
          ),
      },
      { at: r.refunded_at, label: '渠道退款完成 · ' + (r.provider_ref ?? '') },
    ]),
    ...order.payment_exceptions.flatMap((e) => [
      { at: e.created_at, label: '异常付款 · ' + e.payment_ref },
      {
        at: e.refund_receipt?.refunded_at,
        label: '异常付款已退回 · ' + e.payment_ref,
      },
    ]),
  ]
    .filter((e) => e.at)
    .sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!))
  return (
    <section aria-label='订单时间线'>
      <h2 className='mb-3 font-semibold'>订单时间线</h2>
      <ol className='space-y-2 border-l pl-4'>
        {events.map((e, i) => (
          <li key={i} className='flex flex-wrap gap-3 text-sm'>
            <time className='text-muted-foreground'>
              {formatDateTime(e.at)}
            </time>
            {e.label}
          </li>
        ))}
      </ol>
    </section>
  )
}

export function PointOrderDetail({ orderId }: { orderId: string }) {
  const [action, setAction] = useState<'payment' | 'settlement' | null>(null)
  const [review, setReview] = useState<{
    ref: string
    currency: string
    minor: string
  } | null>(null)
  const query = useQuery({
    queryKey: [pointOrderKey, orderId],
    queryFn: () => pointPurchasesApi.order(orderId),
  })
  return (
    <QueryContent query={query}>
      {(order) => (
        <>
          <p className='rounded-md bg-muted p-3 text-sm' role='status'>
            {nextOrderStep(order)}
          </p>
          <DetailList
            items={[
              { label: '订单号', value: <CopyableText value={order.id} /> },
              {
                label: '计费账户',
                value: <CopyableText value={order.billing_account_id} />,
              },
              { label: '商品', value: order.package_name },
              {
                label: '入账状态',
                value: <StatusBadge domain='pointOrder' value={order.state} />,
              },
              {
                label: '实付报价',
                value: formatMinorPrice(
                  order.payment_minor,
                  order.payment_currency,
                  order.payment_minor_digits
                ),
              },
              {
                label: '付费积分',
                value: (
                  <Amount
                    atoms={order.points_atoms}
                    currency={SERVICE_POINTS}
                  />
                ),
              },
              {
                label: '赠送积分',
                value:
                  order.bonus_points_atoms === '0' ? (
                    '—'
                  ) : (
                    <span>
                      <Amount
                        atoms={order.bonus_points_atoms}
                        currency={SERVICE_POINTS}
                      />
                      {order.bonus_expires_at
                        ? ` · ${formatDateTime(order.bonus_expires_at)} 到期`
                        : order.bonus_valid_days
                          ? ` · 付款后 ${order.bonus_valid_days} 天`
                          : ' · 长期有效'}
                      {order.bonus_credit_error &&
                        ` · 发放失败（${order.bonus_credit_error}）`}
                    </span>
                  ),
              },
              {
                label: '下单锚定价',
                value: `1 ${order.payment_currency} = ${formatFxRate(
                  order.anchor.points_numerator,
                  order.anchor.points_denominator
                )} 积分`,
              },
              { label: '报价有效至', value: formatDateTime(order.expires_at) },
              { label: '支付交易号', value: order.payment_ref ?? '—' },
              {
                label: '付款时间',
                value: order.paid_at ? formatDateTime(order.paid_at) : '—',
              },
              {
                label: '入账时间',
                value: order.credited_at
                  ? formatDateTime(order.credited_at)
                  : '—',
              },
              {
                label: '已退款',
                value: formatMinorPrice(
                  order.refunded_minor,
                  order.payment_currency,
                  order.payment_minor_digits
                ),
              },
              {
                label: '渠道结算',
                value: order.settlement
                  ? `${formatMinorPrice(order.settlement.net_minor, order.settlement.currency, order.settlement.minor_digits)} 净到账 · 手续费 ${formatMinorPrice(order.settlement.fee_minor, order.settlement.currency, order.settlement.minor_digits)} · ${order.settlement.reference}`
                  : '—',
              },
            ]}
          />
          <div className='flex flex-wrap gap-2'>
            <Button variant='outline' onClick={() => setAction('payment')}>
              {order.paid_at ? '登记重复付款' : '登记实付'}
            </Button>
            {order.paid_at && !order.settlement && (
              <Button variant='outline' onClick={() => setAction('settlement')}>
                登记渠道结算
              </Button>
            )}
            <CreditRetryAction order={order} />
          </div>
          <PaymentReviewList order={order} onRefund={setReview} />
          {order.state === 'CREDITED' && <RefundsPanel order={order} />}
          <OrderTimeline order={order} />
          {review && (
            <RefundReceiptDialog
              title='登记未入账的原路退款'
              description='核对渠道已退回的全部原币金额。'
              currency={review.currency}
              minor={review.minor}
              successText='原路退款已登记'
              onSubmit={(receipt) =>
                pointPurchasesApi.refundUncredited(order.id, {
                  payment_ref: review.ref,
                  ...receipt,
                })
              }
              onClose={() => setReview(null)}
            />
          )}
          {action === 'payment' && (
            <PaymentDialog order={order} onClose={() => setAction(null)} />
          )}
          {action === 'settlement' && (
            <FormDialog
              title='登记积分订单渠道结算'
              description='按渠道回执登记到账币种、净额和手续费。'
              schema={settlementForm}
              defaultValues={{
                reference: '',
                currency: order.payment_currency,
                net_minor: '',
                fee_minor: '',
                settled_at: '',
              }}
              refresh={refreshKeys}
              successText='渠道结算已登记'
              onSubmit={(body) => pointPurchasesApi.settle(order.id, body)}
              onClose={() => setAction(null)}
            >
              {({ control }) => (
                <>
                  <TextField
                    control={control}
                    name='reference'
                    label='渠道结算凭证号'
                  />
                  <CurrencyField
                    control={control}
                    name='currency'
                    label='到账币种'
                  />
                  <TextField
                    control={control}
                    name='net_minor'
                    label='净到账（最小货币单位）'
                    inputMode='numeric'
                  />
                  <TextField
                    control={control}
                    name='fee_minor'
                    label='手续费（最小货币单位）'
                    inputMode='numeric'
                  />
                  <TextField
                    control={control}
                    name='settled_at'
                    label='渠道结算时间'
                    type='datetime-local'
                  />
                </>
              )}
            </FormDialog>
          )}
        </>
      )}
    </QueryContent>
  )
}
