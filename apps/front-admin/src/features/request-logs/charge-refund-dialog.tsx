import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { Copy, Info } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminUsageCharge } from '@/api/observability'
import { describeError } from '@/lib/api-error'
import {
  atomsToDecimal,
  decimalToAtoms,
  formatCurrencyAtoms,
  isValidCurrencyAmount,
} from '@/lib/money'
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

export function ChargeRefundDialog({
  charge,
  onClose,
}: {
  charge: AdminUsageCharge
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const remainingAtoms =
    BigInt(charge.customer_cost_atoms) - BigInt(charge.refunded_atoms)
  const refundableAtoms = remainingAtoms > 0n ? remainingAtoms : 0n
  const maxDecimal =
    refundableAtoms > 0n
      ? atomsToDecimal(refundableAtoms, charge.customer_currency, { registry })
      : ''

  const [amount, setAmount] = useState(maxDecimal)
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createIdempotencyKey('charge_refund')
  )
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (
        !isValidCurrencyAmount(amount, charge.customer_currency, { registry })
      ) {
        throw new Error(`退款金额格式无效（正数 ${charge.customer_currency}）`)
      }
      const atoms = decimalToAtoms(amount, charge.customer_currency, {
        registry,
      })
      if (BigInt(atoms) > refundableAtoms) {
        throw new Error('退款金额超出当前剩余可退额度')
      }
      if (!reason.trim()) throw new Error('请填写退款原因')
      if (!idempotencyKey.trim()) throw new Error('请填写幂等键')
      if (!confirmed) throw new Error('请先勾选不可逆消费退款确认')
      return billingApi.refundCharge(charge.id, {
        amount_atoms: atoms,
        reason: reason.trim(),
        idempotency_key: idempotencyKey.trim(),
      })
    },
    onSuccess: ({ data }) => {
      toast.success(
        `单笔费用退款已入账（流水 ${data.transaction_id.slice(0, 8)}…）`
      )
      void queryClient.invalidateQueries({ queryKey: ['admin-charges'] })
      void queryClient.invalidateQueries({
        queryKey: ['admin-request-log-detail', charge.request_id],
      })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  async function copyIdempotencyKey() {
    try {
      await navigator.clipboard.writeText(idempotencyKey)
      toast.success('已复制幂等键')
    } catch {
      toast.error('复制失败，请手动选择复制')
    }
  }

  const refundableDisplay = formatCurrencyAtoms(
    refundableAtoms,
    charge.customer_currency,
    { registry }
  )

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='gap-0 overflow-hidden p-0 sm:max-w-[520px]'>
        <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
          <DialogTitle className='text-[15px] font-semibold'>
            单笔调用费用退款 ·{' '}
            <span className='font-mono-tabular text-[13.5px] text-[var(--brand-text)]'>
              CHARGE_REFUND
            </span>
          </DialogTitle>
          <DialogDescription className='sr-only'>
            执行单笔调用消费退款，按原扣费路径逆向退回。
          </DialogDescription>
        </DialogHeader>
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
                <div
                  title={charge.id}
                  className='font-mono-tabular truncate text-[12px] font-semibold text-[var(--text-primary)]'
                >
                  {charge.id}
                </div>
                <div className='mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]'>
                  {charge.organization_name ?? charge.organization_id} ·{' '}
                  {charge.model_public_id ?? charge.model_id}
                </div>
              </div>
              <div className='shrink-0 text-right'>
                <div className='text-[11px] text-[var(--text-muted)]'>
                  剩余可退
                </div>
                <div className='font-mono-tabular text-[13.5px] font-bold text-[var(--status-success)]'>
                  {refundableDisplay}
                </div>
              </div>
            </div>

            <div className='space-y-1.5'>
              <div className='flex items-center justify-between'>
                <Label
                  htmlFor='dlg-cr-amount'
                  className='text-[12.5px] font-semibold'
                >
                  退款金额（{charge.customer_currency}）
                </Label>
                {maxDecimal && (
                  <button
                    type='button'
                    onClick={() => setAmount(maxDecimal)}
                    className='text-[11.5px] font-medium text-[var(--brand-text)] hover:underline'
                  >
                    全额退回 {refundableDisplay}
                  </button>
                )}
              </div>
              <div className='relative'>
                <Input
                  id='dlg-cr-amount'
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  className='font-mono-tabular pr-14 font-semibold'
                  required
                />
                <span className='font-mono-tabular pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11.5px] font-medium text-[var(--text-muted)]'>
                  {charge.customer_currency}
                </span>
              </div>
            </div>

            <div className='space-y-1.5'>
              <Label
                htmlFor='dlg-cr-reason'
                className='text-[12.5px] font-semibold'
              >
                退款原因
              </Label>
              <Textarea
                id='dlg-cr-reason'
                rows={2}
                autoFocus
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder='例如：上游异常输出补偿退款'
                className='resize-none text-[12.5px]'
                required
              />
            </div>

            <div className='space-y-1.5'>
              <Label
                htmlFor='dlg-cr-idem'
                className='text-[12.5px] font-semibold'
              >
                幂等键（idempotency_key）
              </Label>
              <div className='flex items-center gap-2'>
                <Input
                  id='dlg-cr-idem'
                  value={idempotencyKey}
                  onChange={(event) => setIdempotencyKey(event.target.value)}
                  className='font-mono-tabular bg-[var(--bg-surface-subtle)] text-[12px]'
                  required
                />
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  onClick={() => void copyIdempotencyKey()}
                >
                  <Copy className='size-3.5' /> 复制
                </Button>
              </div>
            </div>

            <div className='flex items-start gap-2.5 rounded-lg border border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-3 py-2.5 text-[12px] text-[var(--status-info)]'>
              <Info aria-hidden='true' className='mt-0.5 size-4 shrink-0' />
              <span>
                退款将按原扣费路径逆向退回（现金 / 赠金 /
                套餐额度），并写入不可篡改审计日志。
              </span>
            </div>

            <label
              htmlFor='dlg-cr-confirm'
              className='flex cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2 text-[12px] text-[var(--text-primary)] select-none'
            >
              <Checkbox
                id='dlg-cr-confirm'
                checked={confirmed}
                onCheckedChange={(checked) => setConfirmed(checked === true)}
              />
              <span>确认执行消费退款并写入不可篡改账本，该操作不可逆。</span>
            </label>
          </div>

          <DialogFooter className='border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button
              type='submit'
              disabled={
                mutation.isPending || refundableAtoms <= 0n || !confirmed
              }
            >
              {mutation.isPending ? '提交中…' : '确认退款'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
