import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { catalogApi, pricingApi } from '@/api'
import { type PricingSide } from '@gateway/kernel'
import { Copy, Eye, Plus } from 'lucide-react'
import { type PriceVersionView, type PricingOperation } from '@/api/pricing'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyAtoms } from '@/lib/money'
import {
  OPERATION_OPTIONS,
  operationLabel,
  summarizePriceVersion,
} from '@/lib/pricing'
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
import { StatusBadge } from '@/components/display/status-badge'
import { QueryContent } from '@/components/page/query-content'
import { PricingFormulaDetailDialog } from './pricing-formula-detail-dialog'
import { PricingVersionDialog } from './pricing-version-dialog'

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

export function PricingVersionsPanel() {
  const { currencies, registry } = useCurrencies()
  const [modelFilter, setModelFilter] = useState('all')
  const [sideFilter, setSideFilter] = useState<'all' | PricingSide>('all')
  const [currencyFilter, setCurrencyFilter] = useState('all')
  const [operationFilter, setOperationFilter] = useState<
    'all' | PricingOperation
  >('all')
  const [latestOnly, setLatestOnly] = useState(true)
  const [includeOverrideCards, setIncludeOverrideCards] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [cloningVersion, setCloningVersion] = useState<PriceVersionView | null>(
    null
  )
  const [inspectingVersion, setInspectingVersion] =
    useState<PriceVersionView | null>(null)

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

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex flex-wrap items-center gap-2'>
          <Select value={modelFilter} onValueChange={setModelFilter}>
            <SelectTrigger className='w-52' aria-label='按模型筛选价目表'>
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
            onValueChange={(value) =>
              setSideFilter(value as 'all' | PricingSide)
            }
          >
            <SelectTrigger className='w-36' aria-label='按侧别筛选价目表'>
              <SelectValue placeholder='全部侧别' />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='all'>全部侧别</SelectItem>
              <SelectItem value='CUSTOMER'>客户售价</SelectItem>
              <SelectItem value='SUPPLIER'>供应商成本</SelectItem>
            </SelectContent>
          </Select>

          <Select value={currencyFilter} onValueChange={setCurrencyFilter}>
            <SelectTrigger className='w-36' aria-label='按币种筛选价目表'>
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
            <SelectTrigger className='w-44' aria-label='按操作筛选价目表'>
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

          <div className='flex items-center gap-1.5 pl-1'>
            <Switch
              id='pv-latest-only'
              checked={latestOnly}
              onCheckedChange={setLatestOnly}
            />
            <Label htmlFor='pv-latest-only' className='text-xs'>
              仅看最新生效
            </Label>
          </div>

          <div className='flex items-center gap-1.5 pl-1'>
            <Switch
              id='pv-include-override'
              checked={includeOverrideCards}
              onCheckedChange={setIncludeOverrideCards}
            />
            <Label htmlFor='pv-include-override' className='text-xs'>
              含覆盖专用价卡
            </Label>
          </div>
        </div>

        <Button
          onClick={() => {
            setCloningVersion(null)
            setDialogOpen(true)
          }}
        >
          <Plus className='size-4' /> 新建价目版本
        </Button>
      </div>

      <QueryContent query={versionsQuery}>
        {({ items }) =>
          items.length === 0 ? (
            <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
              当前筛选条件下暂无价目版本，点击右上角「新建价目版本」创建多模态价卡。
            </div>
          ) : (
            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>模型 / 版本</TableHead>
                    <TableHead>操作 / 侧别 / 币种</TableHead>
                    <TableHead>费率与规则摘要</TableHead>
                    <TableHead>来源 / 生效时间</TableHead>
                    <TableHead className='text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((entry) => {
                    const model = entry.model_id
                      ? modelMap.get(entry.model_id)
                      : null
                    const lines = summarizePriceVersion(entry, registry)
                    const hasBounds =
                      entry.pricing_spec.min_charge_atoms !== undefined ||
                      entry.pricing_spec.max_charge_atoms !== undefined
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
                    return (
                      <TableRow key={entry.id}>
                        <TableCell>
                          <div className='font-mono text-xs font-medium'>
                            {entry.model_id
                              ? (model?.public_id ?? entry.model_id)
                              : '全局通配 (*)'}
                          </div>
                          <div className='mt-1 flex flex-wrap gap-1'>
                            <Badge
                              variant='outline'
                              className='font-mono text-[10px]'
                            >
                              v{entry.version}
                            </Badge>
                            {entry.basis !== 'PROVIDER_USAGE' && (
                              <Badge
                                variant='secondary'
                                className='font-mono text-[10px]'
                              >
                                {entry.basis}
                              </Badge>
                            )}
                            {entry.pricing_spec.formula && (
                              <Badge
                                variant='secondary'
                                className='text-[10px]'
                              >
                                {entry.pricing_spec.formula.mode === 'cost_plus'
                                  ? '成本加成'
                                  : '公式'}
                              </Badge>
                            )}
                            {entry.pricing_spec.formula?.async_calibrate && (
                              <Badge variant='outline' className='text-[10px]'>
                                异步校准
                              </Badge>
                            )}
                            {marginPct !== null && (
                              <Badge
                                variant={
                                  marginPct < 0 ? 'destructive' : 'outline'
                                }
                                className='font-mono text-[10px]'
                                title='按 4:1 输入输出比例估算的同币种参考毛利率'
                              >
                                参考毛利{' '}
                                {marginPct > 0
                                  ? `+${marginPct.toFixed(1)}%`
                                  : `${marginPct.toFixed(1)}%`}
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className='flex flex-wrap items-center gap-1'>
                            <Badge variant='outline' className='text-[11px]'>
                              {operationLabel(entry.operation)}
                            </Badge>
                            <StatusBadge
                              domain='pricingSide'
                              value={entry.side}
                            />
                            <StatusBadge
                              domain='currency'
                              value={entry.currency}
                            />
                          </div>
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          <div className='space-y-0.5'>
                            {lines.map((line, index) => (
                              <div key={index}>{line}</div>
                            ))}
                          </div>
                          <div className='mt-1 flex flex-wrap gap-1'>
                            {entry.pricing_spec.quantizers &&
                              Object.keys(entry.pricing_spec.quantizers)
                                .length > 0 && (
                                <Badge
                                  variant='secondary'
                                  className='text-[10px]'
                                >
                                  量化起算
                                </Badge>
                              )}
                            {hasBounds && (
                              <Badge
                                variant='secondary'
                                className='text-[10px]'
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
                        </TableCell>
                        <TableCell className='space-y-1 text-xs'>
                          <div>
                            <StatusBadge
                              domain='pricingSource'
                              value={entry.source}
                            />
                          </div>
                          <div className='text-muted-foreground'>
                            {formatDateTime(entry.effective_from)}
                          </div>
                        </TableCell>
                        <TableCell className='text-right'>
                          <div className='flex justify-end gap-1.5'>
                            {entry.pricing_spec.formula && (
                              <Button
                                type='button'
                                size='sm'
                                variant='ghost'
                                onClick={() => setInspectingVersion(entry)}
                              >
                                <Eye className='size-3.5' /> 查看公式
                              </Button>
                            )}
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              onClick={() => {
                                setCloningVersion(entry)
                                setDialogOpen(true)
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
            </div>
          )
        }
      </QueryContent>

      {dialogOpen && (
        <PricingVersionDialog
          key={cloningVersion?.id ?? 'new'}
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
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
          setDialogOpen(true)
        }}
      />
    </div>
  )
}
