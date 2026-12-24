import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Copy, Info } from 'lucide-react'
import { toast } from 'sonner'
import { type ChargeRefundResult } from '@/api/billing'
import { type AdminUsageCharge } from '@/api/observability'
import { describeError } from '@/lib/api-error'
import {
  atomsToDecimal,
  decimalToAtoms,
  formatCurrencyAtoms,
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

type ChargeRefundDialogProps =
  | {
      open?: boolean
      charge: AdminUsageCharge
      onClose: () => void
      onCompleted?: (
        currency: SettlementCurrency,
        result: ChargeRefundResult
      ) => void
    }
  | {
      open: boolean
      charge?: undefined
      onClose: () => void
      onCompleted: (
        currency: SettlementCurrency,
        result: ChargeRefundResult
      ) => void
    }

export function ChargeRefundDialog({
  open,
  charge,
  onClose,
  onCompleted,
}: ChargeRefundDialogProps) {
  const queryClient = useQueryClient()
  const { settlementCurrencies, registry } = useCurrencies()
  const isOpen = charge ? (open ?? true) : open

  const remainingAtoms = charge
    ? BigInt(charge.customer_cost_atoms) - BigInt(charge.refunded_atoms)
    : 0n
  const refundableAtoms = remainingAtoms > 0n ? remainingAtoms : 0n
  const maxDecimal =
    charge && refundableAtoms > 0n
      ? atomsToDecimal(refundableAtoms, charge.customer_currency, { registry })
      : ''

  const [manualChargeId, setManualChargeId] = useState('')
  const [manualCurrency, setManualCurrency] =
    useState<SettlementCurrency>('USD')
  const [amount, setAmount] = useState(maxDecimal)
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createIdempotencyKey('charge_refund')
  )
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const activeCurrency: SettlementCurrency = charge
    ? charge.customer_currency
    : manualCurrency

  const mutation = useMutation({
    mutationFn: () => {
      const targetChargeId = charge ? charge.id : manualChargeId.trim()
      if (!charge && !uuidSchema.safeParse(targetChargeId).success) {
        throw new Error('请填写有效的调用账单 ID（UUID）')
      }
      if (!isValidCurrencyAmount(amount, activeCurrency, { registry })) {
        throw new Error(
          charge
            ? `退款金额格式无效（正数 ${activeCurrency}）`
            : `退款金额格式无效（${activeCurrency}）`
        )
      }
      const atoms = decimalToAtoms(amount, activeCurrency, { registry })
      if (charge && BigInt(atoms) > refundableAtoms) {
        throw new Error('退款金额超出当前剩余可退额度')
      }
      if (!reason.trim()) throw new Error('请填写退款原因')
      if (!idempotencyKey.trim()) throw new Error('请填写幂等键')
      if (!confirmed) {
        throw new Error(
          charge ? '请先勾选不可逆消费退款确认' : '请先勾选不可逆冲正确认'
        )
      }
      return billingApi.refundCharge(targetChargeId, {
        amount_atoms: atoms,
        reason: reason.trim(),
        idempotency_key: idempotencyKey.trim(),
      })
    },
    onSuccess: ({ data }) => {
      toast.success(
        charge
          ? `单笔费用退款已入账（流水 ${data.transaction_id.slice(0, 8)}…）`
          : '单笔调用费用退款已入账'
      )
      void queryClient.invalidateQueries({ queryKey: ['admin-charges'] })
      if (charge) {
        void queryClient.invalidateQueries({
          queryKey: ['admin-request-log-detail', charge.request_id],
        })
      }
      onCompleted?.(activeCurrency, data)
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

  const refundableDisplay = charge
    ? formatCurrencyAtoms(refundableAtoms, charge.customer_currency, {
        registry,
      })
    : ''

  return (
    <Dialog open={isOpen} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className={
          charge
            ? 'gap-0 overflow-hidden p-0 sm:max-w-[520px]'
            : 'gap-0 overflow-hidden p-0 sm:max-w-[560px]'
        }
      >
        <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
          <DialogTitle className='text-[15px] font-semibold'>
            {charge ? '单笔调用费用退款' : '单笔调用冲正'} ·{' '}
            <span className='font-mono-tabular text-[13.5px] text-[var(--brand-text)]'>
              CHARGE_REFUND
            </span>
          </DialogTitle>
          <DialogDescription className={charge ? 'sr-only' : undefined}>
            {charge
              ? '执行单笔调用消费退款，按原扣费路径逆向退回。'
              : '按调用扣费记录 ID 退还现金与赠金，受幂等键保护，防止重复入账。'}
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

            {charge ? (
              <>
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
                      退款金额（{activeCurrency}）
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
                      {activeCurrency}
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className='space-y-1.5'>
                  <Label htmlFor='dlg-cr-id'>
                    调用账单 ID（charge_id UUID）
                  </Label>
                  <Input
                    id='dlg-cr-id'
                    value={manualChargeId}
                    onChange={(event) => setManualChargeId(event.target.value)}
                    placeholder='0194... UUID'
                    className='font-mono-tabular text-[12.5px]'
                    spellCheck={false}
                    required
                  />
                </div>

                <div className='grid gap-3.5 sm:grid-cols-2'>
                  <div className='space-y-1.5'>
                    <Label htmlFor='dlg-cr-currency'>组织结算币种</Label>
                    <Select
                      value={manualCurrency}
                      onValueChange={(value) =>
                        setManualCurrency(value as SettlementCurrency)
                      }
                    >
                      <SelectTrigger id='dlg-cr-currency' className='w-full'>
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
                    <Label htmlFor='dlg-cr-amount'>
                      退款金额（{activeCurrency}）
                    </Label>
                    <div className='relative'>
                      <Input
                        id='dlg-cr-amount'
                        value={amount}
                        onChange={(event) => setAmount(event.target.value)}
                        placeholder='例如 1.25'
                        className='font-mono-tabular pe-14 text-[13px] font-semibold'
                        spellCheck={false}
                        required
                      />
                      <span className='font-mono-tabular pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11.5px] font-medium text-[var(--text-muted)]'>
                        {activeCurrency}
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )}

            <div className='space-y-1.5'>
              <Label
                htmlFor='dlg-cr-reason'
                className={charge ? 'text-[12.5px] font-semibold' : undefined}
              >
                退款原因
              </Label>
              <Textarea
                id='dlg-cr-reason'
                rows={2}
                autoFocus={Boolean(charge)}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder='例如：上游异常输出补偿退款'
                className={
                  charge ? 'resize-none text-[12.5px]' : 'min-h-16 resize-none'
                }
                required
              />
            </div>

            <div className='space-y-1.5'>
              <Label
                htmlFor='dlg-cr-idem'
                className={charge ? 'text-[12.5px] font-semibold' : undefined}
              >
                幂等键（idempotency_key）
              </Label>
              <div className='flex items-center gap-2'>
                <Input
                  id='dlg-cr-idem'
                  value={idempotencyKey}
                  onChange={(event) => setIdempotencyKey(event.target.value)}
                  className='font-mono-tabular bg-[var(--bg-surface-subtle)] text-[12px]'
                  spellCheck={false}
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
                {charge
                  ? '退款将按原扣费路径逆向退回（现金 / 赠金 / 套餐额度），并写入不可篡改审计日志。'
                  : '冲正将按原扣费结构优先回退赠金与主现金余额，并生成不可变账本流水与审计记录。'}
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
              <span>
                {charge
                  ? '确认执行消费退款并写入不可篡改账本，该操作不可逆。'
                  : '确认执行单笔调用冲正并写入不可篡改账本，该操作不可逆。'}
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
            <Button
              type='submit'
              disabled={
                mutation.isPending ||
                (Boolean(charge) && refundableAtoms <= 0n) ||
                !confirmed
              }
            >
              {mutation.isPending
                ? charge
                  ? '提交中…'
                  : '处理中…'
                : charge
                  ? '确认退款'
                  : '执行单笔调用退款'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
