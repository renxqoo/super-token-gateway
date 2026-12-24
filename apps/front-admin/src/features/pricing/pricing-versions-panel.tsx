import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { catalogApi, pricingApi } from '@/api'
import { type PricingSide } from '@gateway/kernel'
import { Copy, Eye } from 'lucide-react'
import { type PriceVersionView, type PricingOperation } from '@/api/pricing'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyAtoms } from '@/lib/money'
import {
  OPERATION_OPTIONS,
  operationLabel,
  summarizePriceVersion,
} from '@/lib/pricing'
import { cn } from '@/lib/utils'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { ProviderBadge } from '@/components/display/provider-badge'
import { StatusBadge } from '@/components/display/status-badge'
import { DataTableCard } from '@/components/page/data-table-card'
import { FilterToolbar } from '@/components/page/filter-toolbar'
import { QueryContent } from '@/components/page/query-content'
import { PricingFormulaDetailDialog } from './pricing-formula-detail-dialog'
import { PricingVersionDialog } from './pricing-version-dialog'

type QuickViewKey = 'all' | 'negative_margin' | 'formula'

function estimateSameCurrencyMarginPct(
  customer: PriceVersionView,
  supplier: PriceVersionView | undefined
): number | null {
  if (!supplier || customer.currency !== supplier.currency) return null
  const cIn = customer.rates.input_tokens
  const sIn = supplier.rates.input_tokens
  const cOut = customer.rates.output_tokens
  const sOut = supplier.rates.output_tokens
  if (!cIn || !sIn || !cOut || !sOut) return null
  const toVal = (r: { numerator: string; denominator: string }) =>
    Number(r.numerator) / Number(r.denominator)
  const custSample = toVal(cIn) * 4 + toVal(cOut)
  const supSample = toVal(sIn) * 4 + toVal(sOut)
  if (
    !Number.isFinite(custSample) ||
    !Number.isFinite(supSample) ||
    custSample <= 0
  ) {
    return null
  }
  return ((custSample - supSample) / custSample) * 100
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
  const [modelFilter, setModelFilter] = useState('all')
  const [sideFilter, setSideFilter] = useState<'all' | PricingSide>('all')
  const [currencyFilter, setCurrencyFilter] = useState('all')
  const [operationFilter, setOperationFilter] = useState<
    'all' | PricingOperation
  >('all')
  const [latestOnly, setLatestOnly] = useState(true)
  const [includeOverrideCards, setIncludeOverrideCards] = useState(false)
  const [cloningVersion, setCloningVersion] = useState<PriceVersionView | null>(
    null
  )
  const [inspectingVersion, setInspectingVersion] =
    useState<PriceVersionView | null>(null)
  const dialogOpen = createOpen || Boolean(cloningVersion)

  function closeDialog() {
    setCloningVersion(null)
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
      latestOnly,
      includeOverrideCards,
    ],
    queryFn: () =>
      pricingApi.listPriceVersions({
        ...(modelFilter !== 'all' ? { model_id: modelFilter } : {}),
        ...(sideFilter !== 'all' ? { side: sideFilter } : {}),
        ...(currencyFilter !== 'all' ? { currency: currencyFilter } : {}),
        ...(operationFilter !== 'all' ? { operation: operationFilter } : {}),
        latest_only: latestOnly,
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
      const key = `${item.model_id ?? '*'}|${item.operation}|${item.currency}`
      if (!map.has(key)) map.set(key, item)
    }
    return map
  }, [versions])

  const enrichedVersions = useMemo(
    () =>
      versions.map((entry) => {
        const marginPct =
          entry.side === 'CUSTOMER'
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
        return { entry, marginPct }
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
        <Select value={modelFilter} onValueChange={setModelFilter}>
          <SelectTrigger
            className='w-48 bg-[var(--bg-surface)]'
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
            className='w-36 bg-[var(--bg-surface)]'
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
            className='w-32 bg-[var(--bg-surface)]'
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
            className='w-40 bg-[var(--bg-surface)]'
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
            id='pv-latest-only'
            checked={latestOnly}
            onCheckedChange={setLatestOnly}
          />
          <Label
            htmlFor='pv-latest-only'
            className='cursor-pointer text-[12.5px] font-medium whitespace-nowrap text-[var(--text-primary)]'
          >
            仅看最新生效
          </Label>
        </div>

        <div className='flex items-center gap-1.5 pl-1'>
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
            countLabel={`共 ${filteredVersions.length} 条生效价目版本`}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>模型 / 版本与毛利</TableHead>
                  <TableHead>侧别 / 币种与操作</TableHead>
                  <TableHead>费率与规则摘要</TableHead>
                  <TableHead>来源 / 生效时间</TableHead>
                  <TableHead className='w-px text-right whitespace-nowrap'>
                    操作
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredVersions.map(({ entry, marginPct }) => {
                  const model = entry.model_id
                    ? modelMap.get(entry.model_id)
                    : null
                  const lines = summarizePriceVersion(entry, registry)
                  const hasBounds =
                    entry.pricing_spec.min_charge_atoms !== undefined ||
                    entry.pricing_spec.max_charge_atoms !== undefined
                  const isNegative = marginPct !== null && marginPct < 0
                  const primaryLine = lines[0] ?? '—'
                  const secondaryLines = lines.slice(1)
                  return (
                    <TableRow
                      key={entry.id}
                      className={cn(
                        isNegative &&
                          'bg-[var(--status-danger-bg)]/35 hover:bg-[var(--status-danger-bg)]/55'
                      )}
                    >
                      <TableCell className='py-3.5'>
                        <div className='flex items-center gap-2'>
                          {entry.model_id && (
                            <ProviderBadge
                              provider={
                                model?.provider_family ??
                                model?.public_id ??
                                entry.model_id
                              }
                            />
                          )}
                          <span className='font-mono-tabular text-[13.5px] font-semibold whitespace-nowrap text-[var(--text-primary)]'>
                            {entry.model_id
                              ? (model?.public_id ?? entry.model_id)
                              : '全局通配 (*)'}
                          </span>
                          <span className='font-mono-tabular shrink-0 rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-[var(--text-secondary)]'>
                            v{entry.version}
                          </span>
                        </div>
                        <div className='mt-1.5 flex flex-wrap items-center gap-1.5'>
                          {entry.basis !== 'PROVIDER_USAGE' && (
                            <Badge
                              variant='secondary'
                              className='font-mono-tabular text-[11px]'
                            >
                              {entry.basis}
                            </Badge>
                          )}
                          {entry.pricing_spec.formula && (
                            <Badge variant='brand' className='text-[11px]'>
                              {entry.pricing_spec.formula.mode === 'cost_plus'
                                ? '成本加成'
                                : '公式'}
                            </Badge>
                          )}
                          {entry.pricing_spec.formula?.async_calibrate && (
                            <Badge variant='info' className='text-[11px]'>
                              异步校准
                            </Badge>
                          )}
                          {marginPct !== null && (
                            <Badge
                              variant={
                                isNegative
                                  ? 'destructive'
                                  : marginPct > 0
                                    ? 'success'
                                    : 'secondary'
                              }
                              className='font-mono-tabular text-[11px] font-semibold'
                              title='按 4:1 输入输出比例估算的同币种参考毛利率'
                            >
                              参考毛利{' '}
                              {marginPct > 0
                                ? `+${marginPct.toFixed(1)}%`
                                : `${marginPct.toFixed(1)}%`}
                            </Badge>
                          )}
                          {entry.side === 'SUPPLIER' &&
                            !entry.pricing_spec.formula && (
                              <Badge
                                variant='secondary'
                                className='text-[11px]'
                              >
                                基准成本
                              </Badge>
                            )}
                        </div>
                      </TableCell>

                      <TableCell className='py-3.5'>
                        <div className='flex items-center gap-1.5'>
                          <StatusBadge
                            domain='pricingSide'
                            value={entry.side}
                          />
                          <StatusBadge
                            domain='currency'
                            value={entry.currency}
                            className='font-mono-tabular font-semibold'
                          />
                        </div>
                        <div className='mt-1.5'>
                          <span className='font-mono-tabular inline-flex rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[11.5px] whitespace-nowrap text-[var(--text-secondary)]'>
                            {operationLabel(entry.operation)}
                          </span>
                        </div>
                      </TableCell>

                      <TableCell className='py-3.5'>
                        <div
                          className='font-mono-tabular max-w-md truncate text-[13px] font-medium text-[var(--text-primary)]'
                          title={primaryLine}
                        >
                          {primaryLine}
                        </div>
                        {secondaryLines.length > 0 && (
                          <div className='font-mono-tabular mt-1 space-y-0.5 text-[11.5px] text-[var(--text-muted)]'>
                            {secondaryLines.map((line, index) => (
                              <div key={index}>{line}</div>
                            ))}
                          </div>
                        )}
                        {(hasBounds ||
                          (entry.pricing_spec.quantizers &&
                            Object.keys(entry.pricing_spec.quantizers).length >
                              0)) && (
                          <div className='mt-1.5 flex flex-wrap gap-1'>
                            {entry.pricing_spec.quantizers &&
                              Object.keys(entry.pricing_spec.quantizers)
                                .length > 0 && (
                                <Badge
                                  variant='secondary'
                                  className='text-[10.5px]'
                                >
                                  量化起算
                                </Badge>
                              )}
                            {hasBounds && (
                              <Badge
                                variant='secondary'
                                className='font-mono-tabular text-[10.5px]'
                              >
                                {entry.pricing_spec.min_charge_atoms
                                  ? `保底 ${formatCurrencyAtoms(entry.pricing_spec.min_charge_atoms, entry.currency, { registry })}`
                                  : ''}
                                {entry.pricing_spec.min_charge_atoms &&
                                entry.pricing_spec.max_charge_atoms
                                  ? ' / '
                                  : ''}
                                {entry.pricing_spec.max_charge_atoms
                                  ? `封顶 ${formatCurrencyAtoms(entry.pricing_spec.max_charge_atoms, entry.currency, { registry })}`
                                  : ''}
                              </Badge>
                            )}
                          </div>
                        )}
                      </TableCell>

                      <TableCell className='py-3.5 whitespace-nowrap'>
                        <div>
                          <StatusBadge
                            domain='pricingSource'
                            value={entry.source}
                          />
                        </div>
                        <div className='font-mono-tabular mt-1.5 text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                          {formatDateTime(entry.effective_from)}
                        </div>
                      </TableCell>

                      <TableCell className='w-px py-3.5 text-right whitespace-nowrap'>
                        <div className='inline-flex items-center justify-end gap-1.5'>
                          {entry.pricing_spec.formula && (
                            <Button
                              type='button'
                              size='sm'
                              variant='ghost'
                              className='hover-brand-soft h-7 px-2.5 text-[12.5px] font-medium text-[var(--brand-text)] hover:text-[var(--brand-text)]'
                              onClick={() => setInspectingVersion(entry)}
                            >
                              <Eye className='size-3.5' /> 查看公式
                            </Button>
                          )}
                          <Button
                            type='button'
                            size='sm'
                            variant='outline'
                            className='h-7 px-2.5 text-[12.5px]'
                            onClick={() => {
                              setCloningVersion(entry)
                            }}
                          >
                            <Copy className='size-3.5' /> 复制新建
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
        <PricingVersionDialog
          key={cloningVersion?.id ?? 'new'}
          open={dialogOpen}
          onClose={closeDialog}
          models={models}
          initialVersion={cloningVersion}
          existingVersions={versions}
        />
      )}

      <PricingFormulaDetailDialog
        version={inspectingVersion}
        modelPublicId={
          inspectingVersion?.model_id
            ? (modelMap.get(inspectingVersion.model_id)?.public_id ??
              inspectingVersion.model_id)
            : '全局通配 (*)'
        }
        registry={registry}
        onClose={() => setInspectingVersion(null)}
        onClone={(ver) => {
          setCloningVersion(ver)
        }}
      />
    </div>
  )
}
