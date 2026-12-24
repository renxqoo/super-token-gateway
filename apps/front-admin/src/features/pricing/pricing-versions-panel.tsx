import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { catalogApi, pricingApi } from '@/api'
import { type PricingSide } from '@gateway/kernel'
import {
  type PriceVersionLifecycleStatus,
  type PriceVersionView,
  type PricingOperation,
} from '@/api/pricing'
import { OPERATION_OPTIONS } from '@/lib/pricing'
import { cn } from '@/lib/utils'
import { useCurrencies } from '@/hooks/use-currencies'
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
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { DataTableCard } from '@/components/page/data-table-card'
import { FilterToolbar } from '@/components/page/filter-toolbar'
import { QueryContent } from '@/components/page/query-content'
import { PricingFormulaDetailDialog } from './pricing-formula-detail-dialog'
import {
  PricingCancelDialog,
  PricingRetireDialog,
} from './pricing-lifecycle-dialogs'
import { PricingVersionDialog } from './pricing-version-dialog'
import { type PriceVersionDialogMode } from './pricing-version-scope-header'
import {
  estimateSameCurrencyMarginPct,
  PricingVersionTableRow,
  resolveLifecycleStatus,
} from './pricing-version-table-row'

type QuickViewKey = 'all' | 'negative_margin' | 'formula'
type ScopeViewKey = 'active_scheduled' | 'all_history'

type DialogTarget = {
  readonly mode: PriceVersionDialogMode
  readonly version: PriceVersionView
}

export function PricingVersionsPanel({
  createOpen = false,
  onCreateOpenChange,
}: {
  createOpen?: boolean
  onCreateOpenChange?: (open: boolean) => void
}) {
  const { currencies, registry } = useCurrencies()
  const [quickView, setQuickView] = useState<QuickViewKey>('all')
  const [scopeView, setScopeView] = useState<ScopeViewKey>('active_scheduled')
  const [statusFilter, setStatusFilter] = useState<
    'all' | PriceVersionLifecycleStatus
  >('all')
  const [modelFilter, setModelFilter] = useState('all')
  const [sideFilter, setSideFilter] = useState<'all' | PricingSide>('all')
  const [currencyFilter, setCurrencyFilter] = useState('all')
  const [operationFilter, setOperationFilter] = useState<
    'all' | PricingOperation
  >('all')
  const [includeOverrideCards, setIncludeOverrideCards] = useState(false)
  const [dialogTarget, setDialogTarget] = useState<DialogTarget | null>(null)
  const [inspectingVersion, setInspectingVersion] =
    useState<PriceVersionView | null>(null)
  const [cancellingVersion, setCancellingVersion] =
    useState<PriceVersionView | null>(null)
  const [retiringVersion, setRetiringVersion] =
    useState<PriceVersionView | null>(null)
  const dialogOpen = createOpen || Boolean(dialogTarget)

  function closeDialog() {
    setDialogTarget(null)
    onCreateOpenChange?.(false)
  }

  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })

  const versionsQuery = useQuery({
    queryKey: [
      'admin-pricing-versions',
      modelFilter,
      sideFilter,
      currencyFilter,
      operationFilter,
      scopeView,
      statusFilter,
      includeOverrideCards,
    ],
    queryFn: () =>
      pricingApi.listPriceVersions({
        ...(modelFilter !== 'all' ? { model_id: modelFilter } : {}),
        ...(sideFilter !== 'all' ? { side: sideFilter } : {}),
        ...(currencyFilter !== 'all' ? { currency: currencyFilter } : {}),
        ...(operationFilter !== 'all' ? { operation: operationFilter } : {}),
        ...(scopeView === 'active_scheduled'
          ? { latest_only: true, include_scheduled: true }
          : {
              latest_only: false,
              ...(statusFilter !== 'all'
                ? { lifecycle_status: statusFilter }
                : {}),
            }),
        include_override_cards: includeOverrideCards,
      }),
  })

  const models = useMemo(
    () => modelsQuery.data?.items ?? [],
    [modelsQuery.data?.items]
  )
  const modelMap = useMemo(
    () => new Map(models.map((item) => [item.id, item])),
    [models]
  )
  const versions = useMemo(
    () => versionsQuery.data?.items ?? [],
    [versionsQuery.data?.items]
  )
  const supplierByKey = useMemo(() => {
    const map = new Map<string, PriceVersionView>()
    for (const item of versions) {
      if (item.side !== 'SUPPLIER') continue
      const status = resolveLifecycleStatus(item)
      if (status !== 'ACTIVE' && status !== 'SCHEDULED') continue
      const key = `${item.model_id ?? '*'}|${item.operation}|${item.currency}`
      if (!map.has(key) || status === 'ACTIVE') map.set(key, item)
    }
    return map
  }, [versions])

  const enrichedVersions = useMemo(
    () =>
      versions.map((entry) => {
        const lifecycleStatus = resolveLifecycleStatus(entry)
        const marginPct =
          entry.side === 'CUSTOMER' &&
          (lifecycleStatus === 'ACTIVE' || lifecycleStatus === 'SCHEDULED')
            ? estimateSameCurrencyMarginPct(
                entry,
                supplierByKey.get(
                  `${entry.model_id ?? '*'}|${entry.operation}|${entry.currency}`
                ) ??
                  supplierByKey.get(
                    `${entry.model_id ?? '*'}|*|${entry.currency}`
                  )
              )
            : null
        return { entry, lifecycleStatus, marginPct }
      }),
    [versions, supplierByKey]
  )

  const triageCounts = useMemo(() => {
    let negativeMargin = 0
    let formula = 0
    for (const { entry, marginPct } of enrichedVersions) {
      if (marginPct !== null && marginPct < 0) negativeMargin += 1
      if (entry.pricing_spec.formula) formula += 1
    }
    return {
      negativeMargin,
      formula,
    }
  }, [enrichedVersions])

  const filteredVersions = useMemo(() => {
    if (quickView === 'all') return enrichedVersions
    if (quickView === 'negative_margin') {
      return enrichedVersions.filter(
        ({ marginPct }) => marginPct !== null && marginPct < 0
      )
    }
    return enrichedVersions.filter(({ entry }) =>
      Boolean(entry.pricing_spec.formula)
    )
  }, [enrichedVersions, quickView])

  function resolveModelLabel(modelId: string | null): string {
    return modelId
      ? (modelMap.get(modelId)?.public_id ?? modelId)
      : '全局通配 (*)'
  }

  return (
    <div className='space-y-4'>
      <FilterToolbar
        rightSlot={
          <div
            className='flex items-center gap-2'
            role='group'
            aria-label='价卡快捷筛选'
          >
            <button
              type='button'
              aria-pressed={quickView === 'formula'}
              onClick={() =>
                setQuickView((prev) => (prev === 'formula' ? 'all' : 'formula'))
              }
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] whitespace-nowrap transition-colors',
                quickView === 'formula'
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
              )}
            >
              <span>公式 DSL</span>
              <span className='font-mono-tabular text-[11px] opacity-80'>
                {triageCounts.formula}
              </span>
            </button>
            <button
              type='button'
              aria-pressed={quickView === 'negative_margin'}
              onClick={() =>
                setQuickView((prev) =>
                  prev === 'negative_margin' ? 'all' : 'negative_margin'
                )
              }
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] whitespace-nowrap transition-colors',
                quickView === 'negative_margin' ||
                  triageCounts.negativeMargin > 0
                  ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] font-semibold text-[var(--status-danger)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
              )}
            >
              <span
                aria-hidden='true'
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  triageCounts.negativeMargin > 0
                    ? 'bg-[var(--status-danger)]'
                    : 'bg-[var(--text-muted)]'
                )}
              />
              <span>负毛利风险</span>
              <span className='font-mono-tabular text-[11px]'>
                {triageCounts.negativeMargin}
              </span>
            </button>
          </div>
        }
      >
        <div
          className='inline-flex h-9 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5'
          role='group'
          aria-label='价目状态视图'
        >
          {(
            [
              { id: 'active_scheduled', label: '生效与预约' },
              { id: 'all_history', label: '全部历史' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type='button'
              aria-pressed={scopeView === item.id}
              onClick={() => {
                setScopeView(item.id)
                if (item.id === 'active_scheduled') setStatusFilter('all')
              }}
              className={cn(
                'h-8 rounded-md px-3 text-[12.5px] whitespace-nowrap transition-colors',
                scopeView === item.id
                  ? 'bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-xs'
                  : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        {scopeView === 'all_history' && (
          <Select
            value={statusFilter}
            onValueChange={(value) =>
              setStatusFilter(value as 'all' | PriceVersionLifecycleStatus)
            }
          >
            <SelectTrigger
              className='w-36 bg-[var(--bg-surface)]'
              aria-label='按生命周期状态筛选'
            >
              <SelectValue placeholder='全部状态' />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='all'>全部状态</SelectItem>
              <SelectItem value='ACTIVE'>生效中</SelectItem>
              <SelectItem value='SCHEDULED'>待生效预约</SelectItem>
              <SelectItem value='SUPERSEDED'>已替代</SelectItem>
              <SelectItem value='RETIRED'>已停用</SelectItem>
              <SelectItem value='CANCELLED'>已撤销</SelectItem>
            </SelectContent>
          </Select>
        )}

        <Select value={modelFilter} onValueChange={setModelFilter}>
          <SelectTrigger
            className='w-44 bg-[var(--bg-surface)]'
            aria-label='按模型筛选价目表'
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

        <Select
          value={sideFilter}
          onValueChange={(value) => setSideFilter(value as 'all' | PricingSide)}
        >
          <SelectTrigger
            className='w-32 bg-[var(--bg-surface)]'
            aria-label='按侧别筛选价目表'
          >
            <SelectValue placeholder='全部侧别' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部侧别</SelectItem>
            <SelectItem value='CUSTOMER'>客户售价</SelectItem>
            <SelectItem value='SUPPLIER'>供应商成本</SelectItem>
          </SelectContent>
        </Select>

        <Select value={currencyFilter} onValueChange={setCurrencyFilter}>
          <SelectTrigger
            className='w-28 bg-[var(--bg-surface)]'
            aria-label='按币种筛选价目表'
          >
            <SelectValue placeholder='全部币种' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部币种</SelectItem>
            {currencies.map((item) => (
              <SelectItem key={item.code} value={item.code}>
                {item.code} ({item.symbol})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={operationFilter}
          onValueChange={(value) =>
            setOperationFilter(value as 'all' | PricingOperation)
          }
        >
          <SelectTrigger
            className='w-36 bg-[var(--bg-surface)]'
            aria-label='按操作筛选价目表'
          >
            <SelectValue placeholder='全部操作' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部操作</SelectItem>
            {OPERATION_OPTIONS.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className='mx-1 hidden h-5 w-px bg-[var(--border-subtle)] sm:block' />

        <div className='flex items-center gap-1.5'>
          <Switch
            id='pv-include-override'
            checked={includeOverrideCards}
            onCheckedChange={setIncludeOverrideCards}
          />
          <Label
            htmlFor='pv-include-override'
            className='cursor-pointer text-[12.5px] font-medium whitespace-nowrap text-[var(--text-secondary)]'
          >
            含覆盖专用价卡
          </Label>
        </div>
      </FilterToolbar>

      <QueryContent query={versionsQuery}>
        {() => (
          <DataTableCard
            isEmpty={filteredVersions.length === 0}
            emptyTitle='暂无匹配的价目版本'
            emptyDescription='当前筛选条件下未找到价卡记录，点击右上角「新建价目版本」创建多模态价卡。'
            footerLeft={<span>V11 BigInt 精确有理数引擎</span>}
            countLabel={
              scopeView === 'active_scheduled'
                ? `共 ${filteredVersions.length} 条生效与预约价目`
                : `共 ${filteredVersions.length} 条历史价目版本`
            }
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>模型 / 版本与状态</TableHead>
                  <TableHead>侧别 / 币种与操作</TableHead>
                  <TableHead>费率与规则摘要</TableHead>
                  <TableHead>来源 / 生效时间</TableHead>
                  <TableHead className='w-px text-right whitespace-nowrap'>
                    操作
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredVersions.map(
                  ({ entry, lifecycleStatus, marginPct }) => (
                    <PricingVersionTableRow
                      key={entry.id}
                      entry={entry}
                      lifecycleStatus={lifecycleStatus}
                      marginPct={marginPct}
                      model={
                        entry.model_id
                          ? modelMap.get(entry.model_id)
                          : undefined
                      }
                      modelLabel={resolveModelLabel(entry.model_id)}
                      registry={registry}
                      onOpenDialog={(mode, version) =>
                        setDialogTarget({ mode, version })
                      }
                      onInspectFormula={setInspectingVersion}
                      onCancelScheduled={setCancellingVersion}
                      onRetireActive={setRetiringVersion}
                    />
                  )
                )}
              </TableBody>
            </Table>
          </DataTableCard>
        )}
      </QueryContent>

      {dialogOpen && (
        <PricingVersionDialog
          key={`${dialogTarget?.mode ?? 'create'}:${dialogTarget?.version.id ?? 'new'}`}
          open={dialogOpen}
          onClose={closeDialog}
          models={models}
          initialVersion={dialogTarget?.version ?? null}
          existingVersions={versions}
          mode={dialogTarget?.mode ?? 'create'}
        />
      )}

      <PricingCancelDialog
        key={cancellingVersion?.id ?? 'cancel-none'}
        version={cancellingVersion}
        modelPublicId={
          cancellingVersion ? resolveModelLabel(cancellingVersion.model_id) : ''
        }
        onClose={() => setCancellingVersion(null)}
      />

      <PricingRetireDialog
        key={retiringVersion?.id ?? 'retire-none'}
        version={retiringVersion}
        modelPublicId={
          retiringVersion ? resolveModelLabel(retiringVersion.model_id) : ''
        }
        onClose={() => setRetiringVersion(null)}
      />

      <PricingFormulaDetailDialog
        version={inspectingVersion}
        modelPublicId={
          inspectingVersion
            ? resolveModelLabel(inspectingVersion.model_id)
            : '全局通配 (*)'
        }
        registry={registry}
        onClose={() => setInspectingVersion(null)}
        onClone={(ver) => {
          const status = resolveLifecycleStatus(ver)
          setDialogTarget({
            mode: status === 'SCHEDULED' ? 'revise' : 'adjust',
            version: ver,
          })
        }}
      />
    </div>
  )
}
