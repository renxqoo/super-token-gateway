import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { pricingApi } from '@/api'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { CheckCircle2, RefreshCw, Upload } from 'lucide-react'
import { toast } from 'sonner'
import {
  type PricingSyncApplyResponse,
  type PricingSyncDiffItem,
  type PricingSyncDiffStatus,
  type PricingSyncPreviewResponse,
  type PricingSyncProvider,
} from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import { PricingSyncDiffTable } from './pricing-sync-diff-table'

function isApplicable(item: PricingSyncDiffItem): boolean {
  return (
    item.model_id !== null &&
    item.proposed_supplier_rates_usd !== null &&
    item.proposed_customer_rates_usd !== null &&
    item.status !== 'skipped'
  )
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
        <PricingSyncDiffTable
          preview={preview}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          markupPercent={markupPercent}
          visibleItems={visibleItems}
          applicableCount={applicableCount}
          applicableVisibleIds={applicableVisibleIds}
          selectAllState={selectAllState}
          selectedIds={selectedIds}
          isApplicable={isApplicable}
          onToggleAllVisible={toggleAllVisible}
          onToggleRow={toggleRow}
        />
      )}
    </div>
  )
}
