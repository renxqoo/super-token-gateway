import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Info } from 'lucide-react'
import { toast } from 'sonner'
import { type ChargeRefundResult } from '@/api/billing'
import { describeError } from '@/lib/api-error'
import {
  decimalToAtoms,
  formatCurrencyOptionLabel,
  isValidCurrencyAmount,
} from '@/lib/money'
import { createIdempotencyKey, uuidSchema } from '@/lib/validation'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

type ChargeRefundDialogProps = {
  open: boolean
  onClose: () => void
  onCompleted: (
    currency: SettlementCurrency,
    result: ChargeRefundResult
  ) => void
}

export function ChargeRefundDialog({
  open,
  onClose,
  onCompleted,
}: ChargeRefundDialogProps) {
  const { settlementCurrencies, registry } = useCurrencies()
  const [chargeId, setChargeId] = useState('')
  const [chargeCurrency, setChargeCurrency] =
    useState<SettlementCurrency>('USD')
  const [chargeAmount, setChargeAmount] = useState('')
  const [chargeReason, setChargeReason] = useState('')
  const [chargeIdempotencyKey, setChargeIdempotencyKey] = useState(() =>
    createIdempotencyKey('charge_refund')
  )
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!uuidSchema.safeParse(chargeId.trim()).success) {
        throw new Error('请填写有效的调用账单 ID（UUID）')
      }
      if (!isValidCurrencyAmount(chargeAmount, chargeCurrency, { registry })) {
        throw new Error(`退款金额格式无效（${chargeCurrency}）`)
      }
      if (!chargeReason.trim()) throw new Error('请填写退款原因')
      if (!chargeIdempotencyKey.trim()) throw new Error('请填写幂等键')
      if (!confirmed) throw new Error('请先勾选不可逆冲正确认')
      return billingApi.refundCharge(chargeId.trim(), {
        amount_atoms: decimalToAtoms(chargeAmount, chargeCurrency, {
          registry,
        }),
        reason: chargeReason.trim(),
        idempotency_key: chargeIdempotencyKey.trim(),
      })
    },
    onSuccess: ({ data }) => {
      toast.success('单笔调用费用退款已入账')
      onCompleted(chargeCurrency, data)
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='gap-0 overflow-hidden p-0 sm:max-w-[560px]'>
        <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
          <DialogTitle className='text-[15px] font-semibold'>
            单笔调用冲正 ·{' '}
            <span className='font-mono-tabular text-[13.5px] text-[var(--brand-text)]'>
              CHARGE_REFUND
            </span>
          </DialogTitle>
          <DialogDescription>
            按调用扣费记录 ID 退还现金与赠金，受幂等键保护，防止重复入账。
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

            <div className='space-y-1.5'>
              <Label htmlFor='cr-id'>调用账单 ID（charge_id UUID）</Label>
              <Input
                id='cr-id'
                value={chargeId}
                onChange={(event) => setChargeId(event.target.value)}
                placeholder='0194... UUID'
                className='font-mono-tabular text-[12.5px]'
                spellCheck={false}
                required
              />
            </div>

            <div className='grid gap-3.5 sm:grid-cols-2'>
              <div className='space-y-1.5'>
                <Label htmlFor='cr-currency'>组织结算币种</Label>
                <Select
                  value={chargeCurrency}
                  onValueChange={(value) =>
                    setChargeCurrency(value as SettlementCurrency)
                  }
                >
                  <SelectTrigger id='cr-currency' className='w-full'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {settlementCurrencies.map((item) => (
                      <SelectItem key={item.code} value={item.code}>
                        {formatCurrencyOptionLabel(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='cr-amount'>退款金额（{chargeCurrency}）</Label>
                <div className='relative'>
                  <Input
                    id='cr-amount'
                    value={chargeAmount}
                    onChange={(event) => setChargeAmount(event.target.value)}
                    placeholder='例如 1.25'
                    className='font-mono-tabular pe-14 text-[13px] font-semibold'
                    spellCheck={false}
                    required
                  />
                  <span className='font-mono-tabular pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11.5px] font-medium text-[var(--text-muted)]'>
                    {chargeCurrency}
                  </span>
                </div>
              </div>
            </div>

            <div className='space-y-1.5'>
              <Label htmlFor='cr-reason'>退款原因</Label>
              <Textarea
                id='cr-reason'
                rows={2}
                value={chargeReason}
                onChange={(event) => setChargeReason(event.target.value)}
                placeholder='例如：上游异常输出补偿退款'
                className='min-h-16 resize-none'
                required
              />
            </div>

            <div className='space-y-1.5'>
              <Label htmlFor='cr-idem'>幂等键（idempotency_key）</Label>
              <Input
                id='cr-idem'
                value={chargeIdempotencyKey}
                onChange={(event) =>
                  setChargeIdempotencyKey(event.target.value)
                }
                className='font-mono-tabular bg-[var(--bg-surface-subtle)] text-[12px]'
                spellCheck={false}
                required
              />
            </div>

            <div className='flex items-start gap-2.5 rounded-lg border border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-3 py-2.5 text-[12px] text-[var(--status-info)]'>
              <Info aria-hidden='true' className='mt-0.5 size-4 shrink-0' />
              <span>
                冲正将按原扣费结构优先回退赠金与主现金余额，并生成不可变账本流水与审计记录。
              </span>
            </div>

            <label
              htmlFor='cr-confirm'
              className='flex cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2 text-[12px] text-[var(--text-primary)] select-none'
            >
              <Checkbox
                id='cr-confirm'
                checked={confirmed}
                onCheckedChange={(checked) => setConfirmed(checked === true)}
              />
              <span>
                确认执行单笔调用冲正并写入不可篡改账本，该操作不可逆。
              </span>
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
            <Button type='submit' disabled={mutation.isPending || !confirmed}>
              {mutation.isPending ? '处理中…' : '执行单笔调用退款'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
