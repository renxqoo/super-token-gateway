import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { catalogApi, opsApi, pricingApi } from '@/api'
import { Pencil, Plus, Trash2 } from 'lucide-react'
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
  operationLabel,
  parsePositiveRationalInput,
} from '@/lib/pricing'
import { cn } from '@/lib/utils'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { ProviderBadge } from '@/components/display/provider-badge'
import { DataTableCard } from '@/components/page/data-table-card'
import { FilterToolbar } from '@/components/page/filter-toolbar'
import { QueryContent } from '@/components/page/query-content'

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

function OverrideDialog({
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
              <Select value={orgId} disabled={isEdit} onValueChange={setOrgId}>
                <SelectTrigger id='ov-org' className='w-full min-w-0'>
                  <SelectValue placeholder='选择组织' />
                </SelectTrigger>
                <SelectContent>
                  {orgs.map((org) => (
                    <SelectItem key={org.id} value={org.id}>
                      {org.name} · {org.settlement_currency}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className='grid gap-1.5'>
              <Label id='ov-kind-label'>覆盖类型</Label>
              <div
                role='listbox'
                aria-labelledby='ov-kind-label'
                aria-orientation='horizontal'
                className='grid grid-cols-2 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
              >
                <button
                  type='button'
                  role='option'
                  aria-selected={overrideKind === 'MULTIPLIER'}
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
                  role='option'
                  aria-selected={overrideKind === 'EXACT_PRICE'}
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

export function PricingOverridesPanel() {
  const queryClient = useQueryClient()
  const [orgFilter, setOrgFilter] = useState('all')
  const [modelFilter, setModelFilter] = useState('all')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<OrgPricingOverrideView | null>(null)
  const [deleting, setDeleting] = useState<OrgPricingOverrideView | null>(null)

  const overridesQuery = useQuery({
    queryKey: ['admin-pricing-overrides', orgFilter, modelFilter],
    queryFn: () =>
      pricingApi.listOverrides({
        ...(orgFilter !== 'all' ? { organization_id: orgFilter } : {}),
        ...(modelFilter !== 'all' ? { model_id: modelFilter } : {}),
      }),
  })

  const orgsQuery = useQuery({
    queryKey: ['admin-orgs'],
    queryFn: () => opsApi.listOrgs({ limit: 100 }),
  })
  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const customerVersionsQuery = useQuery({
    queryKey: ['admin-pricing-versions', 'select-customer'],
    queryFn: () =>
      pricingApi.listPriceVersions({
        side: 'CUSTOMER',
        latest_only: false,
        include_override_cards: true,
        limit: 200,
      }),
  })

  const orgs = useMemo(
    () => orgsQuery.data?.items ?? [],
    [orgsQuery.data?.items]
  )
  const models = useMemo(
    () => modelsQuery.data?.items ?? [],
    [modelsQuery.data?.items]
  )
  const orgMap = useMemo(
    () => new Map(orgs.map((item) => [item.id, item])),
    [orgs]
  )
  const modelMap = useMemo(
    () => new Map(models.map((item) => [item.id, item])),
    [models]
  )

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      pricingApi.updateOverride(id, { enabled }),
    onSuccess: () => {
      toast.success('客户覆盖状态已更新')
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-overrides'],
      })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => pricingApi.deleteOverride(id),
    onSuccess: () => {
      toast.success('客户价格覆盖已删除')
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-overrides'],
      })
      setDeleting(null)
    },
    onError: (err) => {
      toast.error(describeError(err).message)
      setDeleting(null)
    },
  })

  return (
    <div className='space-y-4'>
      <FilterToolbar
        rightSlot={
          <Button
            disabled={orgs.length === 0}
            onClick={() => {
              setEditing(null)
              setDialogOpen(true)
            }}
          >
            <Plus className='size-4' /> 新建客户覆盖
          </Button>
        }
      >
        <Select value={orgFilter} onValueChange={setOrgFilter}>
          <SelectTrigger
            className='w-52 bg-[var(--bg-surface)]'
            aria-label='按组织筛选覆盖'
          >
            <SelectValue placeholder='全部组织' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部组织</SelectItem>
            {orgs.map((org) => (
              <SelectItem key={org.id} value={org.id}>
                {org.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={modelFilter} onValueChange={setModelFilter}>
          <SelectTrigger
            className='w-52 bg-[var(--bg-surface)]'
            aria-label='按模型筛选覆盖'
          >
            <SelectValue placeholder='全部模型' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部模型</SelectItem>
            {models.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.public_id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FilterToolbar>

      <QueryContent query={overridesQuery}>
        {({ items }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无组织专属定价覆盖'
            emptyDescription='点击右上角「新建客户覆盖」为大客户或协议组织配置定向折扣倍率或独立专属价卡。'
            footerLeft={<span>组织客户定向折扣 · 精确有理数覆盖</span>}
            countLabel={`共 ${items.length} 条覆盖规则`}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>组织 & 币种</TableHead>
                  <TableHead>模型 / 操作</TableHead>
                  <TableHead>覆盖方式与值</TableHead>
                  <TableHead>启用开关</TableHead>
                  <TableHead className='w-px text-right whitespace-nowrap'>
                    操作
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const org = orgMap.get(item.organization_id)
                  const model = item.model_id
                    ? modelMap.get(item.model_id)
                    : null
                  const multiplierBadge =
                    item.override_kind === 'MULTIPLIER' &&
                    item.multiplier_numerator &&
                    item.multiplier_denominator
                      ? (() => {
                          const fmt = formatRationalDisplay(
                            item.multiplier_numerator,
                            item.multiplier_denominator
                          )
                          return `折扣 ${fmt.decimal}x (${fmt.fraction})`
                        })()
                      : null
                  return (
                    <TableRow key={item.id} className='h-[60px]'>
                      <TableCell className='py-3'>
                        <div className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
                          {org?.name ?? item.organization_id}
                        </div>
                        <div className='font-mono-tabular mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                          {item.organization_id.slice(0, 12)}
                          {org ? ` · ${org.settlement_currency}` : ''}
                        </div>
                      </TableCell>
                      <TableCell className='py-3'>
                        <div className='flex items-center gap-2'>
                          {item.model_id && (
                            <ProviderBadge
                              provider={
                                model?.provider_family ??
                                model?.public_id ??
                                item.model_id
                              }
                            />
                          )}
                          <span className='font-mono-tabular text-[12.5px] font-semibold whitespace-nowrap text-[var(--text-primary)]'>
                            {item.model_id
                              ? (model?.public_id ?? item.model_id)
                              : '全部模型 (*)'}
                          </span>
                          <span className='font-mono-tabular text-[12px] whitespace-nowrap text-[var(--text-muted)]'>
                            / {operationLabel(item.operation)}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className='py-3'>
                        {multiplierBadge ? (
                          <span className='font-mono-tabular inline-flex items-center rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2.5 py-1 text-[12px] font-semibold whitespace-nowrap text-[var(--brand-on-soft)]'>
                            {multiplierBadge}
                          </span>
                        ) : (
                          <span className='font-mono-tabular inline-flex items-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-subtle)] px-2.5 py-1 text-[12px] font-semibold whitespace-nowrap text-[var(--text-primary)]'>
                            专属价卡 {item.price_version_id?.slice(0, 8) ?? '—'}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className='py-3'>
                        <Switch
                          aria-label={`切换客户覆盖 ${org?.name ?? item.id} 状态`}
                          checked={item.enabled}
                          disabled={toggleMutation.isPending}
                          onCheckedChange={(checked) =>
                            toggleMutation.mutate({
                              id: item.id,
                              enabled: checked,
                            })
                          }
                        />
                      </TableCell>
                      <TableCell className='w-px py-3 text-right whitespace-nowrap'>
                        <div className='inline-flex items-center justify-end gap-1'>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            aria-label='编辑客户覆盖'
                            onClick={() => {
                              setEditing(item)
                              setDialogOpen(true)
                            }}
                          >
                            <Pencil className='size-4' />
                          </Button>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            className='hover-danger-bg text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                            aria-label='删除客户覆盖'
                            onClick={() => setDeleting(item)}
                          >
                            <Trash2 className='size-4' />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </DataTableCard>
        )}
      </QueryContent>

      {dialogOpen && (
        <OverrideDialog
          key={editing?.id ?? 'new'}
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          override={editing}
          orgs={orgs}
          models={models}
          customerVersions={customerVersionsQuery.data?.items ?? []}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(next) => !next && setDeleting(null)}
        title='删除客户价格覆盖'
        desc='删除后该组织将恢复按标准价目表及公共调价规则计费。'
        confirmText='确认删除'
        destructive
        isLoading={deleteMutation.isPending}
        handleConfirm={() => {
          if (deleting) deleteMutation.mutate(deleting.id)
        }}
      />
    </div>
  )
}
