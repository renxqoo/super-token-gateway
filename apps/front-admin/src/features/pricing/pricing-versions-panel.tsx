import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { catalogApi, pricingApi } from '@/api'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { type PricingSide } from '@gateway/kernel'
import {
  type PriceVersionLifecycleStatus,
  type PriceVersionView,
  type PricingOperation,
} from '@/api/pricing'
import { useCurrencies } from '@/hooks/use-currencies'
import { PricingFormulaDetailDialog } from './pricing-formula-detail-dialog'
import {
  PricingCancelDialog,
  PricingRetireDialog,
} from './pricing-lifecycle-dialogs'
import { PricingVersionDialog } from './pricing-version-dialog'
import { type PriceVersionDialogMode } from './pricing-version-dialog-meta'
import {
  estimateSameCurrencyMarginPct,
  resolveLifecycleStatus,
} from './pricing-version-row-helpers'
import { PricingVersionTableRow } from './pricing-version-table-row'
import {
  PricingVersionsToolbar,
  type PricingQuickViewKey,
  type PricingScopeViewKey,
} from './pricing-versions-toolbar'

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
  const [quickView, setQuickView] = useState<PricingQuickViewKey>('all')
  const [scopeView, setScopeView] =
    useState<PricingScopeViewKey>('active_scheduled')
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
    return { negativeMargin, formula }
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
      <PricingVersionsToolbar
        quickView={quickView}
        onQuickViewChange={setQuickView}
        triageCounts={triageCounts}
        scopeView={scopeView}
        onScopeViewChange={setScopeView}
        statusFilter={statusFilter}
        onStatusFilterChange={setStatusFilter}
        modelFilter={modelFilter}
        onModelFilterChange={setModelFilter}
        sideFilter={sideFilter}
        onSideFilterChange={setSideFilter}
        currencyFilter={currencyFilter}
        onCurrencyFilterChange={setCurrencyFilter}
        operationFilter={operationFilter}
        onOperationFilterChange={setOperationFilter}
        includeOverrideCards={includeOverrideCards}
        onIncludeOverrideCardsChange={setIncludeOverrideCards}
        models={models}
        currencies={currencies}
      />

      <QueryContent query={versionsQuery}>
        {() => (
          <DataTableCard
            isEmpty={filteredVersions.length === 0}
            emptyTitle='暂无匹配的价目版本'
            emptyDescription='当前筛选条件下未找到价卡记录，点击右上角「新建价目版本」创建多模态价卡。'
            footerLeft={<span>BigInt 精确有理数计价引擎</span>}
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
