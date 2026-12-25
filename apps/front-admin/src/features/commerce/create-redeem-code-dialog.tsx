import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { localInputToIso } from '@gateway/console-ui/lib/datetime'
import {
  currencyUnitLabel,
  decimalToAtoms,
  formatCurrencyOptionLabel,
  isValidCurrencyAmount,
} from '@gateway/console-ui/lib/money'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { type SettlementCurrency } from '@gateway/kernel'
import { toast } from 'sonner'
import { type CreateRedeemCodeResult } from '@/api/billing'
import { describeError } from '@/lib/api-error'
import {
  useCurrencies,
  usePlatformDefaultCurrency,
} from '@/hooks/use-currencies'

export function CreateRedeemCodeDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  onCreated: (created: CreateRedeemCodeResult) => void
}) {
  const queryClient = useQueryClient()
  const { settlementCurrencies, registry } = useCurrencies()
  const platformDefaultCurrency = usePlatformDefaultCurrency(
    settlementCurrencies[0]?.code ?? 'USD'
  )
  const [customCode, setCustomCode] = useState('')
  const [currencyOverride, setCurrencyOverride] =
    useState<SettlementCurrency | null>(null)
  const [amount, setAmount] = useState('10')
  const [maxUses, setMaxUses] = useState('1')
  const [expiresAt, setExpiresAt] = useState('')
  const [error, setError] = useState<string | null>(null)

  const currency: SettlementCurrency =
    currencyOverride ??
    (settlementCurrencies.some((item) => item.code === platformDefaultCurrency)
      ? platformDefaultCurrency
      : (settlementCurrencies[0]?.code ?? 'USD'))

  const mutation = useMutation({
    mutationFn: () => {
      if (!isValidCurrencyAmount(amount, currency, { registry })) {
        throw new Error(`赠金额度格式无效（${currency} 正数）`)
      }
      const uses = Number(maxUses)
      if (!Number.isInteger(uses) || uses < 1 || uses > 1_000_000) {
        throw new Error('最大兑换次数必须为正整数')
      }
      if (customCode.trim() && customCode.trim().length < 6) {
        throw new Error('自定义兑换码长度至少 6 位')
      }
      const trimmedExpires = expiresAt.trim()
      const expiresIso = trimmedExpires ? localInputToIso(trimmedExpires) : null
      if (trimmedExpires && !expiresIso) {
        throw new Error('过期时间格式无效')
      }
      return billingApi.createRedeemCode({
        ...(customCode.trim() ? { code: customCode.trim() } : {}),
        currency,
        grant_atoms: decimalToAtoms(amount, currency, { registry }),
        max_uses: uses,
        expires_at: expiresIso ?? null,
      })
    },
    onSuccess: ({ data }) => {
      toast.success('兑换码已创建')
      void queryClient.invalidateQueries({ queryKey: ['admin-redeem-codes'] })
      onCreated(data)
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='gap-0 overflow-hidden p-0 sm:max-w-[580px]'>
        <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
          <DialogTitle className='text-[15px] font-semibold'>
            新建兑换码
          </DialogTitle>
          <DialogDescription>
            完整兑换码明文仅在创建成功时展示一次，请妥善保存并分发。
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
              <Label htmlFor='rc-code'>
                自定义兑换码（可选，留空自动生成）
              </Label>
              <Input
                id='rc-code'
                value={customCode}
                onChange={(event) => setCustomCode(event.target.value)}
                placeholder='STG-LAUNCH-2026'
                className='font-mono-tabular text-[12.5px]'
                spellCheck={false}
              />
            </div>

            <div className='grid gap-3.5 sm:grid-cols-[1.45fr_1fr_1fr]'>
              <div className='space-y-1.5'>
                <Label htmlFor='rc-currency'>币种</Label>
                <Select
                  value={currency}
                  onValueChange={(value) =>
                    setCurrencyOverride(value as SettlementCurrency)
                  }
                >
                  <SelectTrigger id='rc-currency' className='w-full'>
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
                <Label htmlFor='rc-amount'>
                  面值（{currencyUnitLabel(currency, registry)}）
                </Label>
                <Input
                  id='rc-amount'
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  className='font-mono-tabular text-[13px] font-semibold'
                  spellCheck={false}
                  required
                />
              </div>

              <div className='space-y-1.5'>
                <Label htmlFor='rc-uses'>最大可用次数</Label>
                <Input
                  id='rc-uses'
                  type='number'
                  min={1}
                  max={1_000_000}
                  value={maxUses}
                  onChange={(event) => setMaxUses(event.target.value)}
                  className='font-mono-tabular text-[13px] font-semibold'
                  required
                />
              </div>
            </div>

            <div className='space-y-1.5'>
              <Label htmlFor='rc-exp'>过期时间（可选）</Label>
              <Input
                id='rc-exp'
                type='datetime-local'
                step={1}
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
                className='font-mono-tabular text-[12.5px]'
              />
            </div>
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
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '创建中…' : '创建兑换码'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
