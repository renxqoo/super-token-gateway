import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { pricingApi } from '@/api'
import { cn } from '@gateway/console-ui/lib/utils'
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
import { Switch } from '@gateway/console-ui/ui/switch'
import { toast } from 'sonner'
import { type AdminModel } from '@/api/catalog'
import { type AdminOrg } from '@/api/ops'
import {
  type OrgPricingOverrideKind,
  type OrgPricingOverrideView,
  type PriceVersionView,
  type PricingOperation,
} from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import {
  formatRationalDisplay,
  OPERATION_OPTIONS,
  parsePositiveRationalInput,
} from '@/lib/pricing'
import { PricingOrgSelect } from './pricing-org-select'

const WILDCARD_MODEL = '__wildcard__'

function isOverrideVersionCompatible(
  pv: PriceVersionView,
  targetModelId: string,
  targetOperation: PricingOperation
): boolean {
  if (
    pv.cancelled_at ||
    pv.lifecycle_status === 'CANCELLED' ||
    pv.lifecycle_status === 'RETIRED'
  ) {
    return false
  }
  const modelCompatible =
    targetModelId === WILDCARD_MODEL
      ? pv.model_id === null
      : pv.model_id === null || pv.model_id === targetModelId
  if (!modelCompatible) return false
  return pv.operation === '*' || pv.operation === targetOperation
}

function formatDiscountHint(numerator: string, denominator: string): string {
  const val = Number(numerator) / Number(denominator)
  if (!Number.isFinite(val) || val <= 0) return ''
  if (val < 1) {
    const fold = (val * 10).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
    return ` · ${fold} 折`
  }
  return ` · ${(val * 100).toFixed(1).replace(/\.0$/, '')}%`
}

export function PricingOverrideDialog({
  open,
  onClose,
  override,
  orgs,
  models,
  customerVersions,
}: {
  open: boolean
  onClose: () => void
  override: OrgPricingOverrideView | null
  orgs: readonly AdminOrg[]
  models: readonly AdminModel[]
  customerVersions: readonly PriceVersionView[]
}) {
  const isEdit = Boolean(override)
  const queryClient = useQueryClient()

  const [orgId, setOrgId] = useState(
    override?.organization_id ?? orgs[0]?.id ?? ''
  )
  const [overrideKind, setOverrideKind] = useState<OrgPricingOverrideKind>(
    override?.override_kind ?? 'MULTIPLIER'
  )
  const [modelId, setModelId] = useState(
    override ? (override.model_id ?? WILDCARD_MODEL) : WILDCARD_MODEL
  )
  const [operation, setOperation] = useState<PricingOperation>(
    override?.operation ?? '*'
  )
  const [multiplierInput, setMultiplierInput] = useState(() => {
    if (override?.multiplier_numerator && override?.multiplier_denominator) {
      return formatRationalDisplay(
        override.multiplier_numerator,
        override.multiplier_denominator
      ).exact
    }
    return '0.85'
  })
  const [priceVersionId, setPriceVersionId] = useState(
    override?.price_version_id ?? ''
  )
  const [enabled, setEnabled] = useState(override?.enabled ?? true)
  const [error, setError] = useState<string | null>(null)

  const selectedOrg = useMemo(
    () => orgs.find((item) => item.id === orgId),
    [orgs, orgId]
  )

  const multiplierPreview = useMemo(() => {
    try {
      const r = parsePositiveRationalInput(multiplierInput)
      return {
        r,
        hint: formatDiscountHint(r.numerator, r.denominator),
      }
    } catch {
      return null
    }
  }, [multiplierInput])

  const filteredVersions = useMemo(
    () =>
      customerVersions.filter((pv) =>
        isOverrideVersionCompatible(pv, modelId, operation)
      ),
    [customerVersions, modelId, operation]
  )

  const selectedPriceVersionId = useMemo(
    () =>
      filteredVersions.some((pv) => pv.id === priceVersionId)
        ? priceVersionId
        : '',
    [filteredVersions, priceVersionId]
  )

  function clearStalePriceVersion(
    nextModelId: string,
    nextOperation: PricingOperation
  ) {
    if (
      priceVersionId &&
      !customerVersions.some(
        (pv) =>
          pv.id === priceVersionId &&
          isOverrideVersionCompatible(pv, nextModelId, nextOperation)
      )
    ) {
      setPriceVersionId('')
    }
  }

  function handleKindChange(next: OrgPricingOverrideKind) {
    if (isEdit) return
    setOverrideKind(next)
    if (next === 'EXACT_PRICE' && modelId === WILDCARD_MODEL) {
      const nextModelId = models[0]?.id ?? WILDCARD_MODEL
      setModelId(nextModelId)
      clearStalePriceVersion(nextModelId, operation)
    }
  }

  const mutation = useMutation({
    mutationFn: () => {
      if (!orgId) throw new Error('请选择目标组织')
      if (overrideKind === 'MULTIPLIER') {
        const rational = parsePositiveRationalInput(multiplierInput)
        if (override) {
          return pricingApi.updateOverride(override.id, {
            multiplier_numerator: rational.numerator,
            multiplier_denominator: rational.denominator,
            enabled,
          })
        }
        return pricingApi.createOverride({
          organization_id: orgId,
          model_id: modelId === WILDCARD_MODEL ? null : modelId,
          operation,
          override_kind: 'MULTIPLIER',
          multiplier_numerator: rational.numerator,
          multiplier_denominator: rational.denominator,
          enabled,
        })
      }
      if (!selectedPriceVersionId) throw new Error('请选择专属客户价卡版本')
      if (override) {
        return pricingApi.updateOverride(override.id, {
          price_version_id: selectedPriceVersionId,
          enabled,
        })
      }
      if (modelId === WILDCARD_MODEL) {
        throw new Error('专属价卡（EXACT_PRICE）覆盖必须指定具体模型')
      }
      return pricingApi.createOverride({
        organization_id: orgId,
        model_id: modelId,
        operation,
        override_kind: 'EXACT_PRICE',
        price_version_id: selectedPriceVersionId,
        enabled,
      })
    },
    onSuccess: () => {
      toast.success(isEdit ? '客户价格覆盖已更新' : '客户价格覆盖已创建')
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-overrides'],
      })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='flex max-h-[90svh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[560px]'>
        <DialogHeader className='shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-4'>
          <DialogTitle>
            {isEdit ? '编辑客户专属覆盖' : '新建客户专属覆盖'}
          </DialogTitle>
          <DialogDescription>
            为指定组织配置定向折扣倍率（MULTIPLIER）或独立专属价卡（EXACT_PRICE）。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='flex min-h-0 flex-1 flex-col overflow-hidden'
        >
          <div className='flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 py-5'>
            {error && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='ov-org'>目标组织</Label>
              <PricingOrgSelect
                id='ov-org'
                value={orgId}
                disabled={isEdit}
                onValueChange={setOrgId}
                placeholder='选择组织'
                initialOrgs={orgs}
              />
            </div>

            <div className='grid gap-1.5'>
              <Label id='ov-kind-label'>覆盖类型</Label>
              <div
                role='radiogroup'
                aria-labelledby='ov-kind-label'
                className='grid grid-cols-2 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
              >
                <button
                  type='button'
                  role='radio'
                  aria-checked={overrideKind === 'MULTIPLIER'}
                  disabled={isEdit}
                  onClick={() => handleKindChange('MULTIPLIER')}
                  className={cn(
                    'rounded-lg py-1.5 text-[12.5px] whitespace-nowrap transition-colors disabled:opacity-60',
                    overrideKind === 'MULTIPLIER'
                      ? 'bg-[var(--brand-primary)] font-semibold text-[var(--text-on-brand)] shadow-xs'
                      : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  折扣倍率 (MULTIPLIER)
                </button>
                <button
                  type='button'
                  role='radio'
                  aria-checked={overrideKind === 'EXACT_PRICE'}
                  disabled={isEdit}
                  onClick={() => handleKindChange('EXACT_PRICE')}
                  className={cn(
                    'rounded-lg py-1.5 text-[12.5px] whitespace-nowrap transition-colors disabled:opacity-60',
                    overrideKind === 'EXACT_PRICE'
                      ? 'bg-[var(--brand-primary)] font-semibold text-[var(--text-on-brand)] shadow-xs'
                      : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  专属价卡 (EXACT_PRICE)
                </button>
              </div>
            </div>

            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='ov-op'>适用操作</Label>
                <Select
                  value={operation}
                  disabled={isEdit}
                  onValueChange={(v) => {
                    const nextOp = v as PricingOperation
                    setOperation(nextOp)
                    clearStalePriceVersion(modelId, nextOp)
                  }}
                >
                  <SelectTrigger id='ov-op' className='w-full min-w-0'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {OPERATION_OPTIONS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='ov-model'>目标模型</Label>
                <Select
                  value={modelId}
                  disabled={isEdit}
                  onValueChange={(nextModelId) => {
                    setModelId(nextModelId)
                    clearStalePriceVersion(nextModelId, operation)
                  }}
                >
                  <SelectTrigger id='ov-model' className='w-full min-w-0'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {overrideKind === 'MULTIPLIER' && (
                      <SelectItem value={WILDCARD_MODEL}>
                        全部模型 (*)
                      </SelectItem>
                    )}
                    {models.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.public_id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {overrideKind === 'MULTIPLIER' ? (
              <div className='grid gap-1.5'>
                <Label htmlFor='ov-mult'>
                  客户折扣倍率（例如 0.85 或 17/20）
                </Label>
                <div className='flex flex-wrap items-center gap-3'>
                  <Input
                    id='ov-mult'
                    value={multiplierInput}
                    onChange={(e) => setMultiplierInput(e.target.value)}
                    className='font-mono-tabular w-36 font-semibold'
                    required
                  />
                  {multiplierPreview ? (
                    <span className='font-mono-tabular rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] px-3 py-1.5 text-[12px] font-semibold whitespace-nowrap text-[var(--brand-on-soft)]'>
                      精确分数 {multiplierPreview.r.numerator}/
                      {multiplierPreview.r.denominator}
                      {multiplierPreview.hint}
                    </span>
                  ) : (
                    <span className='text-[12px] text-[var(--status-danger)]'>
                      请输入大于 0 的小数或分数
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='ov-pv'>专属客户价卡（CUSTOMER 侧）</Label>
                <Select
                  value={selectedPriceVersionId}
                  onValueChange={setPriceVersionId}
                >
                  <SelectTrigger id='ov-pv' className='w-full min-w-0'>
                    <SelectValue placeholder='选择客户侧价卡版本' />
                  </SelectTrigger>
                  <SelectContent>
                    {filteredVersions.map((pv) => {
                      const model = models.find((m) => m.id === pv.model_id)
                      return (
                        <SelectItem key={pv.id} value={pv.id}>
                          {model?.public_id ?? '*'} · {pv.operation} ·{' '}
                          {pv.currency} · v{pv.version}
                        </SelectItem>
                      )
                    })}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className='flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-3'>
              <div>
                <Label
                  htmlFor='ov-enabled'
                  className='text-[13px] font-semibold text-[var(--text-primary)]'
                >
                  启用该覆盖
                </Label>
                <p className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
                  保存后立即对 {selectedOrg?.name ?? '目标组织'} 的后续请求生效
                </p>
              </div>
              <Switch
                id='ov-enabled'
                checked={enabled}
                onCheckedChange={setEnabled}
              />
            </div>
          </div>

          <DialogFooter className='shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存覆盖'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
