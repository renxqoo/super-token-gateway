import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { IdempotencyField } from '@gateway/console-ui/form/idempotency-field'
import { localInputToIso } from '@gateway/console-ui/lib/datetime'
import {
  currencyUnitLabel,
  decimalToAtoms,
  isValidCurrencyAmount,
} from '@gateway/console-ui/lib/money'
import { createIdempotencyKey } from '@gateway/console-ui/lib/validation'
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
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { Info } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminOrg } from '@/api/orgs'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { resolveCurrencyPrefix } from './org-balance-helpers'

export function WalletGrantDialog({
  org,
  onClose,
}: {
  org: AdminOrg
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { currencies, registry } = useCurrencies()
  const [amount, setAmount] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createIdempotencyKey('wallet_grant')
  )
  const [error, setError] = useState<string | null>(null)
  const currencyPrefix = resolveCurrencyPrefix(
    org.settlement_currency,
    currencies
  )

  const mutation = useMutation({
    mutationFn: () => {
      if (
        !isValidCurrencyAmount(amount, org.settlement_currency, { registry })
      ) {
        throw new Error(`赠金额度格式无效（正数 ${org.settlement_currency}）`)
      }
      if (!reason.trim()) throw new Error('请填写发放原因')
      if (!idempotencyKey.trim()) throw new Error('请填写幂等键')
      const trimmedExpires = expiresAt.trim()
      const expiresIso = trimmedExpires ? localInputToIso(trimmedExpires) : null
      if (trimmedExpires && !expiresIso) {
        throw new Error('到期时间格式无效')
      }
      return billingApi.grantOrgWallet(org.id, {
        amount_atoms: decimalToAtoms(amount, org.settlement_currency, {
          registry,
        }),
        expires_at: expiresIso ?? null,
        reason: reason.trim(),
        idempotency_key: idempotencyKey.trim(),
      })
    },
    onSuccess: () => {
      toast.success('管理员赠金已发放')
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      void queryClient.invalidateQueries({
        queryKey: ['admin-org-detail', org.id],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-org-wallet-grants', org.id],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-org-allocations', org.id],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-[540px]'>
        <DialogHeader>
          <DialogTitle>发放赠金 · {org.name}</DialogTitle>
          <DialogDescription className='font-mono-tabular flex flex-wrap items-center gap-1.5'>
            <span>{org.slug}</span>
            <span>·</span>
            <span>结算币种 {org.settlement_currency}</span>
            <span>·</span>
            <span>赠金优先消耗，支持设置有效期</span>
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
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='wg-amount'>
                赠金额度（{currencyUnitLabel(org.settlement_currency, registry)}
                ）
              </Label>
              <div className='relative'>
                {currencyPrefix && (
                  <span className='font-mono-tabular pointer-events-none absolute inset-s-3 top-1/2 -translate-y-1/2 text-[13px] font-semibold text-[var(--text-muted)]'>
                    {currencyPrefix}
                  </span>
                )}
                <Input
                  id='wg-amount'
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder='例如 100'
                  className={
                    currencyPrefix
                      ? 'font-mono-tabular h-10 ps-8 pe-16 text-[14px] font-semibold'
                      : 'font-mono-tabular h-10 pe-16 text-[14px] font-semibold'
                  }
                  spellCheck={false}
                  required
                />
                <span className='font-mono-tabular pointer-events-none absolute inset-e-3 top-1/2 -translate-y-1/2 text-[11.5px] font-semibold text-[var(--text-muted)]'>
                  {org.settlement_currency}
                </span>
              </div>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='wg-exp'>到期时间（可选）</Label>
              <Input
                id='wg-exp'
                type='datetime-local'
                step={1}
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
                className='font-mono-tabular h-10'
              />
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='wg-reason'>发放原因</Label>
            <Textarea
              id='wg-reason'
              rows={2}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder='大客户试点额度 / 活动赠金'
              className='resize-none'
              required
            />
          </div>
          <IdempotencyField
            id='wg-idem'
            value={idempotencyKey}
            onChange={setIdempotencyKey}
            onRegenerate={() =>
              setIdempotencyKey(createIdempotencyKey('wallet_grant'))
            }
          />
          <div className='flex items-start gap-2.5 rounded-lg border border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-3.5 py-2.5 text-[12px] text-[var(--status-info)]'>
            <Info className='mt-0.5 size-4 shrink-0' aria-hidden='true' />
            <span>
              赠金将以独立批次写入钱包并优先扣减，可在
              {org.kind === 'PERSONAL' ? '账户概览' : '组织概览'}
              中随时撤销未使用余量。
            </span>
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '发放中…' : '确认发放'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
