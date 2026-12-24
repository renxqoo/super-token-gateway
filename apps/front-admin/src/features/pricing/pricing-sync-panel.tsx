import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { pricingApi } from '@/api'
import { CheckCircle2, RefreshCw, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { type ModelPricingRates } from '@/api/catalog'
import {
  type PricingSyncApplyResponse,
  type PricingSyncDiffItem,
  type PricingSyncDiffStatus,
  type PricingSyncPreviewResponse,
  type PricingSyncProvider,
} from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { formatPerMillionRate } from '@/lib/money'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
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
import { EmptyState } from '@/components/page/empty-state'

function isApplicable(item: PricingSyncDiffItem): boolean {
  return (
    item.model_id !== null &&
    item.proposed_supplier_rates_usd !== null &&
    item.proposed_customer_rates_usd !== null &&
    item.status !== 'skipped'
  )
}

function formatRatePair(rates: ModelPricingRates | null): string {
  if (!rates) return '—'
  const input = formatPerMillionRate(rates.input, 'USD')
  const output = formatPerMillionRate(rates.output, 'USD')
  return `入 ${input} / 出 ${output}`
}

function computeRateDeltaPct(
  current: ModelPricingRates | null,
  proposed: ModelPricingRates | null
): number | null {
  if (!current || !proposed) return null
  const curVal = Number(current.input) * 4 + Number(current.output)
  const propVal = Number(proposed.input) * 4 + Number(proposed.output)
  if (!Number.isFinite(curVal) || !Number.isFinite(propVal) || curVal <= 0) {
    return null
  }
  const pct = ((propVal - curVal) / curVal) * 100
  if (Math.abs(pct) < 0.05) return null
  return Math.round(pct)
}

const SYNC_FILTER_LABELS: Record<'all' | PricingSyncDiffStatus, string> = {
  all: '全部',
  added: '新增',
  updated: '变更',
  unchanged: '无变化',
  skipped: '跳过',
}

export function PricingSyncPanel() {
  const queryClient = useQueryClient()
  const [source, setSource] = useState<PricingSyncProvider>('openrouter')
  const [catalogUrl, setCatalogUrl] = useState('')
  const [markupPercent, setMarkupPercent] = useState('20')
  const [modelIdsText, setModelIdsText] = useState('')
  const [statusFilter, setStatusFilter] = useState<
    'all' | PricingSyncDiffStatus
  >('all')
  const [preview, setPreview] = useState<PricingSyncPreviewResponse | null>(
    null
  )
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [applyResult, setApplyResult] =
    useState<PricingSyncApplyResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  const computedBps = useMemo(() => {
    const pct = Number(markupPercent)
    if (!Number.isFinite(pct) || pct < 0 || pct > 10_000) return null
    return Math.round(pct * 100)
  }, [markupPercent])

  const previewMutation = useMutation({
    mutationFn: () => {
      if (computedBps === null || computedBps > 1_000_000) {
        throw new Error('客户加价百分比必须为 0–10000 之间的有效数字')
      }
      const modelIds = modelIdsText
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
      return pricingApi.previewPricingSync({
        source,
        ...(catalogUrl.trim() ? { catalog_url: catalogUrl.trim() } : {}),
        markup_bps: computedBps,
        ...(modelIds.length > 0 ? { model_ids: modelIds } : {}),
      })
    },
    onSuccess: ({ data }) => {
      setPreview(data)
      setApplyResult(null)
      setError(null)
      const autoSelect = new Set(
        data.items
          .filter(
            (item) =>
              isApplicable(item) &&
              (item.status === 'added' || item.status === 'updated')
          )
          .map((item) => item.model_id!)
      )
      setSelectedIds(autoSelect)
      toast.success('价格目录差异预览已生成')
    },
    onError: (err) => setError(describeError(err).message),
  })

  const applyMutation = useMutation({
    mutationFn: () => {
      if (!preview) throw new Error('请先预览差异')
      const entries = preview.items
        .filter((item) => isApplicable(item) && selectedIds.has(item.model_id!))
        .map((item) => ({
          model_id: item.model_id!,
          supplier_rates_usd: item.proposed_supplier_rates_usd!,
          customer_rates_usd: item.proposed_customer_rates_usd!,
        }))
      if (entries.length === 0) {
        throw new Error('请至少勾选一条已注册模型的变更项')
      }
      return pricingApi.applyPricingSync({
        source: preview.source,
        markup_bps: computedBps ?? 0,
        entries,
      })
    },
    onSuccess: ({ data }) => {
      setApplyResult(data)
      setError(null)
      const totalVersions = data.price_versions?.length ?? data.applied_count
      toast.success(
        `已原子更新 ${data.applied_count} 个模型（写入 ${totalVersions} 条价目版本）`
      )
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-versions'],
      })
    },
    onError: (err) => setError(describeError(err).message),
  })

  const visibleItems = useMemo(() => {
    if (!preview) return []
    if (statusFilter === 'all') return preview.items
    return preview.items.filter((item) => item.status === statusFilter)
  }, [preview, statusFilter])

  const applicableVisibleIds = useMemo(
    () =>
      visibleItems
        .filter(isApplicable)
        .map((item) => item.model_id!)
        .filter(Boolean),
    [visibleItems]
  )

  const applicableCount = useMemo(() => {
    if (!preview) return 0
    return preview.items.filter(isApplicable).length
  }, [preview])

  const selectedVisibleCount = useMemo(
    () => applicableVisibleIds.filter((id) => selectedIds.has(id)).length,
    [applicableVisibleIds, selectedIds]
  )

  const selectAllState: boolean | 'indeterminate' =
    applicableVisibleIds.length === 0 || selectedVisibleCount === 0
      ? false
      : selectedVisibleCount === applicableVisibleIds.length
        ? true
        : 'indeterminate'

  function toggleAllVisible(checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      for (const id of applicableVisibleIds) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  function toggleRow(modelId: string, checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(modelId)
      else next.delete(modelId)
      return next
    })
  }

  return (
    <div className='space-y-5'>
      <section className='token-card space-y-4 p-5'>
        <div className='flex flex-wrap items-end justify-between gap-4'>
          <div className='flex flex-wrap items-end gap-5'>
            <div className='grid gap-1.5'>
              <Label
                htmlFor='ps-source'
                className='text-[12px] font-semibold text-[var(--text-secondary)]'
              >
                价格数据源
              </Label>
              <Select
                value={source}
                onValueChange={(value) =>
                  setSource(value as PricingSyncProvider)
                }
              >
                <SelectTrigger id='ps-source' className='w-52'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='openrouter'>
                    OpenRouter（openrouter）
                  </SelectItem>
                  <SelectItem value='litellm'>LiteLLM（litellm）</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className='grid gap-1.5'>
              <Label
                htmlFor='ps-markup'
                className='text-[12px] font-semibold text-[var(--text-secondary)]'
              >
                客户加价 (%)
              </Label>
              <div className='flex items-center gap-2'>
                <Input
                  id='ps-markup'
                  type='number'
                  step='0.5'
                  min='0'
                  value={markupPercent}
                  onChange={(event) => setMarkupPercent(event.target.value)}
                  placeholder='20'
                  className='font-mono-tabular w-24 font-semibold'
                />
                {computedBps !== null && (
                  <span className='font-mono-tabular rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2.5 py-1.5 text-[11.5px] font-medium whitespace-nowrap text-[var(--text-secondary)]'>
                    = +{computedBps.toLocaleString()} bps
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className='flex shrink-0 flex-wrap items-center gap-2.5'>
            <Button
              type='button'
              variant={preview ? 'outline' : 'default'}
              disabled={previewMutation.isPending}
              onClick={() => previewMutation.mutate()}
            >
              <RefreshCw className='size-4' />
              {previewMutation.isPending ? '正在拉取并比对…' : '预览差异'}
            </Button>

            {preview && (
              <Button
                type='button'
                disabled={applyMutation.isPending || selectedIds.size === 0}
                onClick={() => applyMutation.mutate()}
              >
                <Upload className='size-4' />
                {applyMutation.isPending
                  ? '正在原子写入…'
                  : `原子应用选中项（${selectedIds.size}）`}
              </Button>
            )}
          </div>
        </div>

        <div className='grid gap-4 border-t border-[var(--border-subtle)] pt-3.5 sm:grid-cols-2'>
          <div className='grid gap-1.5'>
            <Label
              htmlFor='ps-url'
              className='text-[12px] font-semibold text-[var(--text-secondary)]'
            >
              自定义目录 JSON URL（可选）
            </Label>
            <Input
              id='ps-url'
              value={catalogUrl}
              onChange={(event) => setCatalogUrl(event.target.value)}
              placeholder='留空使用官方社区地址'
              className='font-mono-tabular text-[12.5px]'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label
              htmlFor='ps-models'
              className='text-[12px] font-semibold text-[var(--text-secondary)]'
            >
              过滤模型 ID（逗号分隔，可选）
            </Label>
            <Input
              id='ps-models'
              value={modelIdsText}
              onChange={(event) => setModelIdsText(event.target.value)}
              placeholder='gpt-4o, claude-sonnet-4-5, deepseek-reasoner'
              className='font-mono-tabular text-[12.5px]'
            />
          </div>
        </div>

        {error && (
          <Alert variant='destructive'>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </section>

      {applyResult && (
        <Alert className='border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'>
          <CheckCircle2 className='size-4 text-[var(--status-success)]' />
          <AlertTitle className='font-semibold text-[var(--status-success)]'>
            社区定价已原子应用
          </AlertTitle>
          <AlertDescription className='text-[var(--status-success)]'>
            成功更新 {applyResult.applied_count} 个模型
            {applyResult.price_versions && applyResult.price_versions.length > 0
              ? `（共写入 ${applyResult.price_versions.length} 条价目版本）`
              : ''}
            ，网关配置纪元已自动刷新。
          </AlertDescription>
        </Alert>
      )}

      {!preview && !previewMutation.isPending && (
        <EmptyState
          icon={<RefreshCw className='size-5' />}
          title='社区价格差异比对'
          description='选择 OpenRouter 或 LiteLLM 数据源并设定客户加价比例，点击「预览差异」拉取最新社区价目表，核对涨跌幅度后按需勾选原子写入。'
          className='min-h-[300px]'
        />
      )}

      {preview && (
        <div className='space-y-4'>
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <div className='flex flex-wrap items-center gap-2 text-[12px]'>
              <Badge
                variant='success'
                className='font-mono-tabular font-semibold'
              >
                新增 {preview.summary.added}
              </Badge>
              <Badge
                variant='warning'
                className='font-mono-tabular font-semibold'
              >
                变更 {preview.summary.updated}
              </Badge>
              <Badge variant='secondary' className='font-mono-tabular'>
                无变化 {preview.summary.unchanged}
              </Badge>
              <Badge variant='outline' className='font-mono-tabular'>
                跳过 {preview.summary.skipped}
              </Badge>
              <span className='font-mono-tabular ml-1 text-[var(--text-muted)]'>
                抓取时间 {formatDateTime(preview.fetched_at)}
              </span>
            </div>

            <div className='inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5 text-[12px]'>
              {(
                ['all', 'added', 'updated', 'unchanged', 'skipped'] as const
              ).map((key) => (
                <button
                  key={key}
                  type='button'
                  onClick={() => setStatusFilter(key)}
                  className={cn(
                    'rounded-md px-2.5 py-1 whitespace-nowrap transition-colors',
                    statusFilter === key
                      ? 'bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-xs'
                      : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {SYNC_FILTER_LABELS[key]}
                </button>
              ))}
            </div>
          </div>

          <DataTableCard
            isEmpty={visibleItems.length === 0}
            emptyTitle='当前筛选下无差异条目'
            emptyDescription='请切换上方状态筛选，或调整过滤模型 ID 后重新预览差异。'
            footerLeft={
              <span>
                可应用条目：{applicableCount}（需先在模型目录注册对应
                public_id）
              </span>
            }
            countLabel={`共 ${visibleItems.length} 条`}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className='w-10'>
                    <Checkbox
                      aria-label='全选当前可应用模型'
                      checked={selectAllState}
                      disabled={applicableVisibleIds.length === 0}
                      onCheckedChange={(value) =>
                        toggleAllVisible(value === true)
                      }
                    />
                  </TableHead>
                  <TableHead>模型 ID</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className='text-right'>
                    当前上游成本 (USD/1M)
                  </TableHead>
                  <TableHead className='text-right'>建议上游成本</TableHead>
                  <TableHead className='text-right'>
                    建议客户价 (+{markupPercent || '0'}%)
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleItems.map((item) => {
                  const canApply = isApplicable(item)
                  const checked =
                    item.model_id !== null && selectedIds.has(item.model_id)
                  const deltaPct = computeRateDeltaPct(
                    item.current_supplier_rates_usd,
                    item.proposed_supplier_rates_usd
                  )
                  const mutedRow =
                    item.status === 'skipped' || item.status === 'unchanged'
                  return (
                    <TableRow key={`${item.public_id}-${item.status}`}>
                      <TableCell>
                        <Checkbox
                          aria-label={`选择应用 ${item.public_id}`}
                          disabled={!canApply}
                          checked={checked}
                          onCheckedChange={(value) => {
                            if (item.model_id) {
                              toggleRow(item.model_id, value === true)
                            }
                          }}
                        />
                      </TableCell>
                      <TableCell>
                        <div className='flex items-center gap-2'>
                          <ProviderBadge provider={item.public_id} />
                          <span
                            className={cn(
                              'font-mono-tabular text-[13px] font-semibold whitespace-nowrap',
                              item.status === 'skipped'
                                ? 'text-[var(--text-muted)]'
                                : 'text-[var(--text-primary)]'
                            )}
                          >
                            {item.public_id}
                          </span>
                        </div>
                        {(item.model_id === null || item.reason) && (
                          <div className='mt-1 flex flex-wrap items-center gap-1.5'>
                            {item.model_id === null && (
                              <Badge
                                variant='outline'
                                className='text-[10.5px]'
                              >
                                未在模型目录注册
                              </Badge>
                            )}
                            {item.reason && (
                              <span className='text-[11.5px] text-[var(--text-muted)]'>
                                原因：{item.reason}
                              </span>
                            )}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          domain='pricingSyncStatus'
                          value={item.status}
                        />
                      </TableCell>
                      <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap text-[var(--text-secondary)]'>
                        {item.current_supplier_rates_usd
                          ? formatRatePair(item.current_supplier_rates_usd)
                          : '— (未录入)'}
                      </TableCell>
                      <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap'>
                        <span
                          className={cn(
                            mutedRow
                              ? 'text-[var(--text-muted)]'
                              : 'font-semibold text-[var(--text-primary)]'
                          )}
                        >
                          {formatRatePair(item.proposed_supplier_rates_usd)}
                        </span>
                        {deltaPct !== null && (
                          <span
                            className={cn(
                              'ml-1.5 inline-flex items-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap',
                              deltaPct < 0
                                ? 'bg-[var(--status-success-bg)] text-[var(--status-success)]'
                                : 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                            )}
                          >
                            {deltaPct < 0
                              ? `↓ ${deltaPct}%`
                              : `↑ +${deltaPct}%`}
                          </span>
                        )}
                      </TableCell>
                      <TableCell
                        className={cn(
                          'font-mono-tabular text-right text-[12.5px] whitespace-nowrap',
                          mutedRow
                            ? 'text-[var(--text-muted)]'
                            : 'font-semibold text-[var(--brand-text)]'
                        )}
                      >
                        {formatRatePair(item.proposed_customer_rates_usd)}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </DataTableCard>
        </div>
      )}
    </div>
  )
}
