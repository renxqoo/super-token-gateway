import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { IdempotencyField } from '@gateway/console-ui/form/idempotency-field'
import {
  currencyUnitLabel,
  decimalToAtoms,
  isValidCurrencyAmount,
} from '@gateway/console-ui/lib/money'
import { createIdempotencyKey } from '@gateway/console-ui/lib/validation'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Checkbox } from '@gateway/console-ui/ui/checkbox'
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

function normalizeSignedAmount(raw: string): string {
  const trimmed = raw.trim()
  return /^\+(?=\d)/.test(trimmed) ? trimmed.slice(1) : trimmed
}

export function WalletAdjustDialog({
  org,
  onClose,
}: {
  org: AdminOrg
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { currencies, registry } = useCurrencies()
  const [delta, setDelta] = useState('')
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createIdempotencyKey('wallet_adjust')
  )
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const currencyPrefix = resolveCurrencyPrefix(
    org.settlement_currency,
    currencies
  )

  const projectedAtoms = useMemo(() => {
    const normalized = normalizeSignedAmount(delta)
    if (
      !normalized ||
      !isValidCurrencyAmount(normalized, org.settlement_currency, {
        allowNegative: true,
        registry,
      })
    ) {
      return null
    }
    try {
      const deltaAtoms = BigInt(
        decimalToAtoms(normalized, org.settlement_currency, {
          allowNegative: true,
          registry,
        })
      )
      return (BigInt(org.cash_atoms) + deltaAtoms).toString()
    } catch {
      return null
    }
  }, [delta, org.cash_atoms, org.settlement_currency, registry])

  const projectedNegative =
    projectedAtoms !== null && BigInt(projectedAtoms) < 0n

  const mutation = useMutation({
    mutationFn: () => {
      const normalized = normalizeSignedAmount(delta)
      if (
        !isValidCurrencyAmount(normalized, org.settlement_currency, {
          allowNegative: true,
          registry,
        })
      ) {
        throw new Error(
          `调账金额格式无效（支持非零正负 ${org.settlement_currency}）`
        )
      }
      if (!reason.trim()) throw new Error('请填写调账原因')
      if (!idempotencyKey.trim()) throw new Error('请填写幂等键')
      return billingApi.adjustOrgWallet(org.id, {
        cash_delta_atoms: decimalToAtoms(normalized, org.settlement_currency, {
          allowNegative: true,
          registry,
        }),
        reason: reason.trim(),
        idempotency_key: idempotencyKey.trim(),
      })
    },
    onSuccess: () => {
      toast.success('钱包现金调账已生效并写入审计日志')
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      void queryClient.invalidateQueries({
        queryKey: ['admin-org-detail', org.id],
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
          <DialogTitle>钱包现金调账 · {org.name}</DialogTitle>
          <DialogDescription className='font-mono-tabular flex flex-wrap items-center gap-1.5'>
            <span>{org.slug}</span>
            <span>·</span>
            <span>当前现金余额</span>
            <Amount
              atoms={org.cash_atoms}
              currency={org.settlement_currency}
              registry={registry}
              className='font-semibold text-[var(--text-primary)]'
            />
            <span>({org.settlement_currency})</span>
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
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <Label htmlFor='wa-delta'>
                现金变动额（
                {currencyUnitLabel(org.settlement_currency, registry)}
                ，支持负值）
              </Label>
              {projectedAtoms !== null && (
                <span
                  className={
                    projectedNegative
                      ? 'font-mono-tabular text-[12px] font-medium text-[var(--status-danger)]'
                      : 'font-mono-tabular text-[12px] font-medium text-[var(--status-success)]'
                  }
                >
                  调账后预计：
                  <Amount
                    atoms={projectedAtoms}
                    currency={org.settlement_currency}
                    registry={registry}
                  />
                </span>
              )}
            </div>
            <div className='relative'>
              {currencyPrefix && (
                <span className='font-mono-tabular pointer-events-none absolute inset-s-3 top-1/2 -translate-y-1/2 text-[13px] font-semibold text-[var(--text-muted)]'>
                  {currencyPrefix}
                </span>
              )}
              <Input
                id='wa-delta'
                value={delta}
                onChange={(event) => setDelta(event.target.value)}
                placeholder='例如 +50.00 或 -10.50'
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
            <p className='text-[12px] text-[var(--text-muted)]'>
              正数为对公入账 / 补款，负数为人工扣减 / 冲正。
            </p>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='wa-reason'>调账原因</Label>
            <Textarea
              id='wa-reason'
              rows={2}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder='线下对公转账入账 / 异常费用冲正'
              className='resize-none'
              required
            />
          </div>
          <IdempotencyField
            id='wa-idem'
            value={idempotencyKey}
            onChange={setIdempotencyKey}
            onRegenerate={() =>
              setIdempotencyKey(createIdempotencyKey('wallet_adjust'))
            }
          />
          <div className='flex items-start gap-2.5 rounded-lg border border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-3.5 py-2.5 text-[12px] text-[var(--status-info)]'>
            <Info className='mt-0.5 size-4 shrink-0' aria-hidden='true' />
            <span>
              提交后将写入不可篡改账本流水与管理员审计日志，并实时计入 I1–I6
              资金守恒核账。
            </span>
          </div>
          <label
            htmlFor='wa-confirm'
            className='flex cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2.5 text-[12px] text-[var(--text-primary)] select-none'
          >
            <Checkbox
              id='wa-confirm'
              checked={confirmed}
              onCheckedChange={(checked) => setConfirmed(checked === true)}
            />
            <span>确认向 {org.name} 写入不可撤销的现金账本调账流水。</span>
          </label>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={!confirmed || mutation.isPending}>
              {mutation.isPending ? '提交中…' : '确认调账'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
