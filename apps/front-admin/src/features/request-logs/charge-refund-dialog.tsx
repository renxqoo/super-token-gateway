import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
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

  const [amount, setAmount] = useState(
    refundableAtoms > 0n
      ? atomsToDecimal(refundableAtoms, charge.customer_currency, { registry })
      : ''
  )
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createIdempotencyKey('charge_refund')
  )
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

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>单笔调用费用退款（CHARGE_REFUND）</DialogTitle>
          <DialogDescription>
            账单 {charge.id} · 剩余可退{' '}
            {formatCurrencyAtoms(refundableAtoms, charge.customer_currency, {
              registry,
            })}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='dlg-cr-amount'>
              退款金额（{charge.customer_currency}）
            </Label>
            <Input
              id='dlg-cr-amount'
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='dlg-cr-reason'>退款原因</Label>
            <Input
              id='dlg-cr-reason'
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder='例如：上游异常输出补偿退款'
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='dlg-cr-idem'>幂等键（idempotency_key）</Label>
            <Input
              id='dlg-cr-idem'
              value={idempotencyKey}
              onChange={(event) => setIdempotencyKey(event.target.value)}
              className='font-mono text-xs'
              required
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button
              type='submit'
              disabled={mutation.isPending || refundableAtoms <= 0n}
            >
              {mutation.isPending ? '提交中…' : '确认退款'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
