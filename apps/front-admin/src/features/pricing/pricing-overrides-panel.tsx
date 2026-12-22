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
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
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
import { StatusBadge } from '@/components/display/status-badge'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'

const WILDCARD_MODEL = '__wildcard__'

function isOverrideVersionCompatible(
  pv: PriceVersionView,
  targetModelId: string,
  targetOperation: PricingOperation
): boolean {
  const modelCompatible =
    targetModelId === WILDCARD_MODEL
      ? pv.model_id === null
      : pv.model_id === null || pv.model_id === targetModelId
  if (!modelCompatible) return false
  return pv.operation === '*' || pv.operation === targetOperation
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
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>
            {isEdit ? '编辑客户价格覆盖' : '新建客户价格覆盖'}
          </DialogTitle>
          <DialogDescription>
            为大客户或协议组织配置专属折扣倍率（MULTIPLIER）或指定客户价卡（EXACT_PRICE）。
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
            <Label htmlFor='ov-org'>目标组织</Label>
            <Select value={orgId} disabled={isEdit} onValueChange={setOrgId}>
              <SelectTrigger id='ov-org'>
                <SelectValue placeholder='选择组织' />
              </SelectTrigger>
              <SelectContent>
                {orgs.map((org) => (
                  <SelectItem key={org.id} value={org.id}>
                    {org.name} ({org.settlement_currency})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className='grid gap-3 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='ov-kind'>覆盖类型</Label>
              <Select
                value={overrideKind}
                disabled={isEdit}
                onValueChange={(value) => {
                  const next = value as OrgPricingOverrideKind
                  setOverrideKind(next)
                  if (next === 'EXACT_PRICE' && modelId === WILDCARD_MODEL) {
                    const nextModelId = models[0]?.id ?? WILDCARD_MODEL
                    setModelId(nextModelId)
                    clearStalePriceVersion(nextModelId, operation)
                  }
                }}
              >
                <SelectTrigger id='ov-kind'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='MULTIPLIER'>
                    折扣倍率 (MULTIPLIER)
                  </SelectItem>
                  <SelectItem value='EXACT_PRICE'>
                    专属价卡 (EXACT_PRICE)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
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
                <SelectTrigger id='ov-op'>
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
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='ov-model'>目标模型</Label>
            <Select
              value={modelId}
              disabled={isEdit}
              onValueChange={(nextModelId) => {
                setModelId(nextModelId)
                clearStalePriceVersion(nextModelId, operation)
              }}
            >
              <SelectTrigger id='ov-model'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {overrideKind === 'MULTIPLIER' && (
                  <SelectItem value={WILDCARD_MODEL}>全部模型 (*)</SelectItem>
                )}
                {models.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.public_id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {overrideKind === 'MULTIPLIER' ? (
            <div className='grid gap-1.5'>
              <Label htmlFor='ov-mult'>
                客户折扣倍率（例如 0.85 或 17/20）
              </Label>
              <Input
                id='ov-mult'
                value={multiplierInput}
                onChange={(e) => setMultiplierInput(e.target.value)}
                className='font-mono'
                required
              />
            </div>
          ) : (
            <div className='grid gap-1.5'>
              <Label htmlFor='ov-pv'>专属客户价卡（CUSTOMER 侧）</Label>
              <Select
                value={selectedPriceVersionId}
                onValueChange={setPriceVersionId}
              >
                <SelectTrigger id='ov-pv'>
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

          <div className='flex items-center justify-between rounded-md border px-3 py-2'>
            <Label htmlFor='ov-enabled'>启用该覆盖</Label>
            <Switch
              id='ov-enabled'
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>

          <DialogFooter>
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
    queryKey: ['admin-pricing-versions-customer'],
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
    <SectionCard
      title='组织客户专属覆盖（Org Overrides）'
      description='为指定组织配置全模型或单模型折扣倍率，或绑定专属客户价卡。'
      actions={
        <Button
          size='sm'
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
      <div className='flex flex-wrap items-center gap-2'>
        <Select value={orgFilter} onValueChange={setOrgFilter}>
          <SelectTrigger className='w-52' aria-label='按组织筛选覆盖'>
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
          <SelectTrigger className='w-52' aria-label='按模型筛选覆盖'>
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
      </div>

      <QueryContent query={overridesQuery}>
        {({ items }) =>
          items.length === 0 ? (
            <div className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
              暂无组织专属定价覆盖。
            </div>
          ) : (
            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>组织</TableHead>
                    <TableHead>模型 / 操作</TableHead>
                    <TableHead>覆盖方式 / 值</TableHead>
                    <TableHead>启用</TableHead>
                    <TableHead className='text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => {
                    const org = orgMap.get(item.organization_id)
                    const model = item.model_id
                      ? modelMap.get(item.model_id)
                      : null
                    const valueText =
                      item.override_kind === 'MULTIPLIER' &&
                      item.multiplier_numerator &&
                      item.multiplier_denominator
                        ? (() => {
                            const fmt = formatRationalDisplay(
                              item.multiplier_numerator,
                              item.multiplier_denominator
                            )
                            return `${fmt.decimal}x (${fmt.fraction})`
                          })()
                        : `价卡 ${item.price_version_id?.slice(0, 8) ?? '—'}`
                    return (
                      <TableRow key={item.id}>
                        <TableCell>
                          <div className='font-medium'>
                            {org?.name ?? item.organization_id}
                          </div>
                          {org && (
                            <Badge
                              variant='outline'
                              className='mt-0.5 text-[10px]'
                            >
                              {org.settlement_currency}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          <div>
                            {item.model_id
                              ? (model?.public_id ?? item.model_id)
                              : '全部模型 (*)'}
                          </div>
                          <div className='text-muted-foreground'>
                            {operationLabel(item.operation)}
                          </div>
                        </TableCell>
                        <TableCell className='space-y-1'>
                          <StatusBadge
                            domain='overrideKind'
                            value={item.override_kind}
                          />
                          <div className='font-mono text-xs font-semibold'>
                            {valueText}
                          </div>
                        </TableCell>
                        <TableCell>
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
                        <TableCell className='text-right'>
                          <div className='inline-flex items-center gap-1'>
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
                              aria-label='删除客户覆盖'
                              onClick={() => setDeleting(item)}
                            >
                              <Trash2 className='size-4 text-destructive' />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )
        }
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
    </SectionCard>
  )
}
