import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { Info } from 'lucide-react'
import { toast } from 'sonner'
import {
  type OrderRefundResult,
  type PaymentOrder,
  type PaymentProvider,
  type PaymentRefundKind,
} from '@/api/billing'
import { describeError } from '@/lib/api-error'
import {
  formatCurrencyAtoms,
  formatFiatCents,
  parseFiatToCents,
} from '@/lib/money'
import { cn } from '@/lib/utils'
import { createIdempotencyKey } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

const PROVIDER_DISPLAY: Record<PaymentProvider, string> = {
  stripe: 'Stripe',
  alipay: 'Alipay',
  wechat: 'WeChat',
  epay: 'Epay',
}

function createOrderRefundIdempotencyKey(): string {
  return typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : createIdempotencyKey('order_refund')
}

export function OrderRefundDialog({
  order,
  onClose,
  onCompleted,
}: {
  order: PaymentOrder | null
  onClose: () => void
  onCompleted: (order: PaymentOrder, result: OrderRefundResult) => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const remainingCents = order
    ? Math.max(0, order.fiat_amount_cents - order.refunded_fiat_cents)
    : 0
  const minorDigits = order
    ? (registry[order.fiat_currency]?.minor_digits ?? 2)
    : 2
  const divisor = 10 ** minorDigits
  const [fiatAmount, setFiatAmount] = useState(
    (remainingCents / divisor).toFixed(minorDigits)
  )
  const [kind, setKind] = useState<PaymentRefundKind>('REFUND')
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createOrderRefundIdempotencyKey()
  )
  const [externalRefundId, setExternalRefundId] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const parsedCents = parseFiatToCents(fiatAmount, minorDigits)
  const estimatedCreditAtoms =
    order && parsedCents !== null && order.fiat_amount_cents > 0
      ? (
          (BigInt(order.credit_atoms) * BigInt(parsedCents)) /
          BigInt(order.fiat_amount_cents)
        ).toString()
      : null
  const estimatedBonusAtoms =
    order && parsedCents !== null && order.fiat_amount_cents > 0
      ? (
          (BigInt(order.bonus_atoms) * BigInt(parsedCents)) /
          BigInt(order.fiat_amount_cents)
        ).toString()
      : null

  const mutation = useMutation({
    mutationFn: () => {
      if (!order) throw new Error('未选择订单')
      const cents = parseFiatToCents(fiatAmount, minorDigits)
      if (cents === null || cents > remainingCents) {
        throw new Error(
          `退款金额须在 0.01 至 ${(remainingCents / divisor).toFixed(minorDigits)} ${order.fiat_currency} 之间`
        )
      }
      if (!reason.trim()) throw new Error('请填写退款原因')
      if (idempotencyKey.trim().length < 8) {
        throw new Error('幂等键长度须至少 8 个字符')
      }
      if (!confirmed) throw new Error('请先勾选不可逆退款流水确认')
      return billingApi.refundOrder(order.id, {
        fiat_cents: cents,
        kind,
        reason: reason.trim(),
        idempotency_key: idempotencyKey.trim(),
        ...(externalRefundId.trim()
          ? { external_refund_id: externalRefundId.trim() }
          : {}),
      })
    },
    onSuccess: ({ data }) => {
      toast.success(
        data.refund_status === 'PENDING'
          ? '订单退款已受理，等待渠道确认（PENDING）'
          : kind === 'CHARGEBACK'
            ? '拒付争议已登记'
            : '订单退款已处理'
      )
      void queryClient.invalidateQueries({ queryKey: ['admin-orders'] })
      if (order) {
        void queryClient.invalidateQueries({
          queryKey: ['admin-order-refunds', order.id],
        })
        onCompleted(order, data)
      }
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open={Boolean(order)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='gap-0 overflow-hidden p-0 sm:max-w-[560px]'>
        <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
          <DialogTitle className='text-[15px] font-semibold'>
            订单退款 / 拒付处理
          </DialogTitle>
          <DialogDescription>
            执行部分或全额法币退款、登记支付渠道拒付争议并原子追回对应入账额度。
          </DialogDescription>
        </DialogHeader>

        {order && (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              setError(null)
              mutation.mutate()
            }}
          >
            <div className='space-y-4 px-6 py-5'>
              {error && (
                <Alert variant='destructive'>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              <div className='token-well flex items-center justify-between gap-4 px-3.5 py-2.5'>
                <div className='min-w-0'>
                  <div className='font-mono-tabular truncate text-[12px] font-semibold text-[var(--text-primary)]'>
                    {order.id}
                  </div>
                  <div className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                    {PROVIDER_DISPLAY[order.provider]} · 订单总额{' '}
                    <span className='font-mono-tabular font-medium text-[var(--text-secondary)]'>
                      {formatFiatCents(
                        order.fiat_amount_cents,
                        order.fiat_currency,
                        registry
                      )}
                    </span>
                  </div>
                </div>
                <div className='shrink-0 text-right'>
                  <div className='text-[11px] text-[var(--text-muted)]'>
                    剩余可退
                  </div>
                  <div className='font-mono-tabular text-[14px] font-bold text-[var(--status-success)]'>
                    {formatFiatCents(
                      remainingCents,
                      order.fiat_currency,
                      registry
                    )}
                  </div>
                </div>
              </div>

              <div
                role='radiogroup'
                aria-label='处理类型'
                className='grid grid-cols-2 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
              >
                <button
                  type='button'
                  role='radio'
                  aria-checked={kind === 'REFUND'}
                  onClick={() => setKind('REFUND')}
                  className={cn(
                    'h-8 rounded-lg border text-[12.5px] transition-colors',
                    kind === 'REFUND'
                      ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-semibold text-[var(--brand-text)] shadow-xs'
                      : 'border-transparent font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  退款 REFUND
                </button>
                <button
                  type='button'
                  role='radio'
                  aria-checked={kind === 'CHARGEBACK'}
                  onClick={() => setKind('CHARGEBACK')}
                  className={cn(
                    'h-8 rounded-lg border text-[12.5px] transition-colors',
                    kind === 'CHARGEBACK'
                      ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] font-semibold text-[var(--status-danger)] shadow-xs'
                      : 'border-transparent font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  拒付 CHARGEBACK
                </button>
              </div>

              <div className='space-y-1.5'>
                <div className='flex items-center justify-between gap-2'>
                  <Label htmlFor='ref-amount'>
                    法币金额（{order.fiat_currency}）
                  </Label>
                  <button
                    type='button'
                    className='text-[11.5px] font-medium text-[var(--brand-text)] hover:underline'
                    onClick={() =>
                      setFiatAmount(
                        (remainingCents / divisor).toFixed(minorDigits)
                      )
                    }
                  >
                    全额退回{' '}
                    {formatFiatCents(
                      remainingCents,
                      order.fiat_currency,
                      registry
                    )}
                  </button>
                </div>
                <div className='relative'>
                  <Input
                    id='ref-amount'
                    value={fiatAmount}
                    onChange={(event) => setFiatAmount(event.target.value)}
                    className='font-mono-tabular pe-14 text-[13px] font-semibold'
                    spellCheck={false}
                    required
                  />
                  <span className='font-mono-tabular pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11.5px] font-medium text-[var(--text-muted)]'>
                    {order.fiat_currency}
                  </span>
                </div>
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='ref-reason'>原因说明</Label>
                <Textarea
                  id='ref-reason'
                  rows={2}
                  autoFocus
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder='例如：客户申请部分余额退回，经核实剩余可用余额充足。'
                  className='min-h-16 resize-none'
                  required
                />
              </div>

              <div className='grid gap-3 sm:grid-cols-2'>
                <div className='space-y-1.5'>
                  <Label htmlFor='ref-idem'>幂等键（idempotency_key）</Label>
                  <Input
                    id='ref-idem'
                    value={idempotencyKey}
                    onChange={(event) => setIdempotencyKey(event.target.value)}
                    className='font-mono-tabular bg-[var(--bg-surface-subtle)] text-[11.5px]'
                    spellCheck={false}
                    required
                  />
                </div>
                <div className='space-y-1.5'>
                  <Label htmlFor='ref-ext'>外部渠道退款号（可选）</Label>
                  <Input
                    id='ref-ext'
                    value={externalRefundId}
                    onChange={(event) =>
                      setExternalRefundId(event.target.value)
                    }
                    placeholder='如 Stripe re_…'
                    className='font-mono-tabular text-[12px]'
                    spellCheck={false}
                  />
                </div>
              </div>

              {estimatedCreditAtoms !== null &&
                estimatedBonusAtoms !== null && (
                  <div className='flex items-start gap-2.5 rounded-lg border border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-3 py-2.5 text-[12px] text-[var(--status-info)]'>
                    <Info
                      aria-hidden='true'
                      className='mt-0.5 size-4 shrink-0'
                    />
                    <span>
                      按比例预估扣回主余额{' '}
                      <span className='font-mono-tabular font-semibold'>
                        -
                        {formatCurrencyAtoms(
                          estimatedCreditAtoms,
                          order.credit_currency,
                          { registry }
                        )}
                      </span>
                      {BigInt(estimatedBonusAtoms) > 0n && (
                        <>
                          、赠金追回{' '}
                          <span className='font-mono-tabular font-semibold'>
                            -
                            {formatCurrencyAtoms(
                              estimatedBonusAtoms,
                              order.credit_currency,
                              { registry }
                            )}
                          </span>
                        </>
                      )}
                      ；若触发推广返佣，将同步按推荐人组织结算币种追回。
                    </span>
                  </div>
                )}

              <label
                htmlFor='order-refund-confirm'
                className='flex cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2 text-[12px] text-[var(--text-primary)] select-none'
              >
                <Checkbox
                  id='order-refund-confirm'
                  checked={confirmed}
                  onCheckedChange={(checked) => setConfirmed(checked === true)}
                />
                <span>确认按比例追回余额/赠金/返佣并提交不可逆退款流水。</span>
              </label>
            </div>

            <DialogFooter className='border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
              <Button
                type='button'
                variant='outline'
                disabled={mutation.isPending}
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                type='submit'
                variant={kind === 'CHARGEBACK' ? 'destructive' : 'default'}
                disabled={mutation.isPending || !confirmed}
              >
                {mutation.isPending ? '提交中…' : '确认执行'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
