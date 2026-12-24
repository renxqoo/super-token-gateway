import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { billingApi, opsApi } from '@/api'
import { Copy, Info, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminOrg } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { localInputToIso } from '@/lib/datetime'
import {
  atomsToDecimal,
  currencyUnitLabel,
  decimalToAtoms,
  formatCurrencyOptionLabel,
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Amount } from '@/components/display/amount'

function normalizeSignedAmount(raw: string): string {
  const trimmed = raw.trim()
  return /^\+(?=\d)/.test(trimmed) ? trimmed.slice(1) : trimmed
}

function resolveCurrencyPrefix(
  currency: string,
  currencies: readonly { code: string; symbol: string }[]
): string | null {
  const symbol = currencies.find((c) => c.code === currency)?.symbol
  if (!symbol || symbol.length > 2 || /^[A-Za-z]+$/.test(symbol)) return null
  return symbol
}

function IdempotencyField({
  id,
  value,
  onChange,
  onRegenerate,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  onRegenerate: () => void
}) {
  return (
    <div className='grid gap-1.5'>
      <div className='flex items-center justify-between gap-2'>
        <Label htmlFor={id}>幂等键 (Idempotency-Key)</Label>
        <button
          type='button'
          onClick={onRegenerate}
          className='inline-flex items-center gap-1 text-[12px] font-medium text-[var(--brand-text)] hover:underline'
        >
          <RefreshCw className='size-3' aria-hidden='true' />
          <span>重新生成</span>
        </button>
      </div>
      <div className='flex min-w-0 items-center gap-2'>
        <Input
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className='font-mono-tabular min-w-0 flex-1 bg-[var(--bg-surface-subtle)] text-[12px] text-[var(--text-secondary)]'
          spellCheck={false}
          required
        />
        <Button
          type='button'
          size='sm'
          variant='outline'
          aria-label='复制幂等键'
          onClick={() => {
            void navigator.clipboard
              .writeText(value)
              .then(() => toast.success('幂等键已复制'))
              .catch(() => toast.error('复制失败'))
          }}
        >
          <Copy className='size-3.5' aria-hidden='true' />
          <span>复制</span>
        </Button>
      </div>
    </div>
  )
}

export function EditOrgDialog({
  org,
  onClose,
}: {
  org: AdminOrg
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { settlementCurrencies, currencies, registry } = useCurrencies()
  const [name, setName] = useState(org.name)
  const [settlementCurrency, setSettlementCurrency] = useState(
    org.settlement_currency
  )
  const [customerGroupId, setCustomerGroupId] = useState(
    org.customer_group_id ?? ''
  )
  const [minBalance, setMinBalance] = useState(
    atomsToDecimal(org.min_balance_atoms, org.settlement_currency, { registry })
  )
  const [maxConcurrency, setMaxConcurrency] = useState(
    String(org.max_concurrency)
  )
  const [allowMemberKeyCreation, setAllowMemberKeyCreation] = useState(
    org.allow_member_key_creation !== false
  )
  const [disabled, setDisabled] = useState(org.disabled)
  const [error, setError] = useState<string | null>(null)

  const currencyOptions = useMemo(() => {
    const hasCurrent = settlementCurrencies.some(
      (item) => item.code === org.settlement_currency
    )
    if (hasCurrent) return settlementCurrencies
    const currentMeta = currencies.find(
      (item) => item.code === org.settlement_currency
    )
    return currentMeta
      ? [currentMeta, ...settlementCurrencies]
      : settlementCurrencies
  }, [settlementCurrencies, currencies, org.settlement_currency])

  const mutation = useMutation({
    mutationFn: () => {
      if (!name.trim()) throw new Error('请填写组织名称')
      if (
        !isValidCurrencyAmount(minBalance, settlementCurrency, {
          allowZero: true,
          allowNegative: true,
          registry,
        })
      ) {
        throw new Error(`最低余额阈值格式无效（${settlementCurrency}）`)
      }
      const conc = Number(maxConcurrency)
      if (!Number.isInteger(conc) || conc < 1 || conc > 100_000) {
        throw new Error('最大并发须为 1–100,000 整数')
      }
      const trimmedGroup = customerGroupId.trim()
      return opsApi.updateOrg(org.id, {
        name: name.trim(),
        ...(settlementCurrency !== org.settlement_currency
          ? { settlement_currency: settlementCurrency }
          : {}),
        customer_group_id: trimmedGroup ? trimmedGroup : null,
        min_balance_atoms: decimalToAtoms(minBalance, settlementCurrency, {
          allowZero: true,
          allowNegative: true,
          registry,
        }),
        max_concurrency: conc,
        ...(org.kind === 'TEAM'
          ? { allow_member_key_creation: allowMemberKeyCreation }
          : {}),
        disabled,
      })
    },
    onSuccess: () => {
      toast.success(
        org.kind === 'PERSONAL' ? '个人账户配置已更新' : '组织配置已更新'
      )
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      void queryClient.invalidateQueries({
        queryKey: ['admin-org-detail', org.id],
      })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  const entityLabel = org.kind === 'PERSONAL' ? '个人账户' : '组织'

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-[560px]'>
        <DialogHeader>
          <DialogTitle>
            编辑{entityLabel}：{org.name}
          </DialogTitle>
          <DialogDescription>
            零流水{entityLabel}支持切换结算币种；已产生账务流水的{entityLabel}
            将锁定结算币种（返回 409 currency_locked）。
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
              <Label htmlFor='eo-name'>
                {org.kind === 'PERSONAL' ? '账户名称' : '组织名称'}
              </Label>
              <Input
                id='eo-name'
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='eo-currency'>结算币种</Label>
              <Select
                value={settlementCurrency}
                onValueChange={setSettlementCurrency}
              >
                <SelectTrigger id='eo-currency' className='w-full'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {currencyOptions.map((item) => (
                    <SelectItem key={item.code} value={item.code}>
                      {formatCurrencyOptionLabel(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='eo-min'>
                最低余额阈值（{currencyUnitLabel(settlementCurrency, registry)}
                ）
              </Label>
              <Input
                id='eo-min'
                value={minBalance}
                onChange={(event) => setMinBalance(event.target.value)}
                className='font-mono-tabular'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='eo-conc'>最大并发数</Label>
              <Input
                id='eo-conc'
                type='number'
                value={maxConcurrency}
                onChange={(event) => setMaxConcurrency(event.target.value)}
                className='font-mono-tabular'
                required
              />
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='eo-group'>
              专属客户组 ID（customer_group_id，可选）
            </Label>
            <Input
              id='eo-group'
              value={customerGroupId}
              onChange={(event) => setCustomerGroupId(event.target.value)}
              placeholder='例如 vip-org（留空表示不分组）'
              className='font-mono-tabular'
            />
          </div>
          {org.kind === 'TEAM' && (
            <div className='token-well flex items-center justify-between px-3.5 py-2.5'>
              <div className='space-y-0.5'>
                <Label htmlFor='eo-allow-member-key'>
                  允许普通成员自主创建 API Key
                </Label>
                <p className='text-[12px] text-[var(--text-muted)]'>
                  关闭后仅 OWNER 与 ADMIN 可创建新 API Key。
                </p>
              </div>
              <Switch
                id='eo-allow-member-key'
                checked={allowMemberKeyCreation}
                onCheckedChange={setAllowMemberKeyCreation}
              />
            </div>
          )}
          <div className='token-well flex items-center justify-between px-3.5 py-2.5'>
            <div className='space-y-0.5'>
              <Label htmlFor='eo-disabled'>停用{entityLabel}</Label>
              <p className='text-[12px] text-[var(--text-muted)]'>
                停用后该{entityLabel}名下全部 API Key 推理请求将被拒绝。
              </p>
            </div>
            <Switch
              id='eo-disabled'
              checked={disabled}
              onCheckedChange={setDisabled}
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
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
