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
import { StatCard } from '@/components/display/stat-card'
import { StatusBadge } from '@/components/display/status-badge'
import { SectionCard } from '@/components/page/section-card'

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

  const applicableCount = useMemo(() => {
    if (!preview) return 0
    return preview.items.filter(isApplicable).length
  }, [preview])

  function toggleRow(modelId: string, checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(modelId)
      else next.delete(modelId)
      return next
    })
  }

  return (
    <div className='space-y-6'>
      <SectionCard
        title='社区价格目录同步配置'
        description='拉取 OpenRouter / LiteLLM 公开价格或自定义 JSON，结合加价比例生成差异预览后原子生效。'
      >
        <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
          <div className='grid gap-1.5'>
            <Label htmlFor='ps-source'>价格数据源</Label>
            <Select
              value={source}
              onValueChange={(value) => setSource(value as PricingSyncProvider)}
            >
              <SelectTrigger id='ps-source'>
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
            <Label htmlFor='ps-markup'>
              客户加价百分比（%
              {computedBps !== null ? ` · = ${computedBps} bps` : ''}）
            </Label>
            <Input
              id='ps-markup'
              type='number'
              step='0.5'
              min='0'
              value={markupPercent}
              onChange={(event) => setMarkupPercent(event.target.value)}
              placeholder='20'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='ps-url'>自定义目录 JSON URL（可选）</Label>
            <Input
              id='ps-url'
              value={catalogUrl}
              onChange={(event) => setCatalogUrl(event.target.value)}
              placeholder='留空使用官方社区地址'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='ps-models'>过滤模型 ID（逗号分隔，可选）</Label>
            <Input
              id='ps-models'
              value={modelIdsText}
              onChange={(event) => setModelIdsText(event.target.value)}
              placeholder='gpt-4o, claude-3.7-sonnet'
            />
          </div>
        </div>

        {error && (
          <Alert variant='destructive'>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className='flex flex-wrap items-center justify-between gap-3'>
          <Button
            type='button'
            disabled={previewMutation.isPending}
            onClick={() => previewMutation.mutate()}
          >
            <RefreshCw className='size-4' />
            {previewMutation.isPending ? '正在拉取并比对…' : '预览差异'}
          </Button>

          {preview && (
            <Button
              type='button'
              variant='default'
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
      </SectionCard>

      {applyResult && (
        <Alert>
          <CheckCircle2 className='size-4 text-emerald-600' />
          <AlertTitle>社区定价已原子应用</AlertTitle>
          <AlertDescription>
            成功更新 {applyResult.applied_count} 个模型
            {applyResult.price_versions && applyResult.price_versions.length > 0
              ? `（共写入 ${applyResult.price_versions.length} 条价目版本）`
              : ''}
            ，网关配置纪元已自动刷新。
          </AlertDescription>
        </Alert>
      )}

      {preview && (
        <div className='space-y-4'>
          <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
            <StatCard label='新增定价（added）' value={preview.summary.added} />
            <StatCard
              label='价格变更（updated）'
              value={preview.summary.updated}
            />
            <StatCard
              label='无变化（unchanged）'
              value={preview.summary.unchanged}
            />
            <StatCard
              label='跳过（skipped）'
              value={preview.summary.skipped}
              hint={`抓取时间 ${formatDateTime(preview.fetched_at)}`}
            />
          </div>

          <div className='flex flex-wrap items-center justify-between gap-3'>
            <div className='flex flex-wrap items-center gap-2'>
              {(
                ['all', 'added', 'updated', 'unchanged', 'skipped'] as const
              ).map((key) => (
                <Button
                  key={key}
                  type='button'
                  size='sm'
                  variant={statusFilter === key ? 'secondary' : 'outline'}
                  onClick={() => setStatusFilter(key)}
                >
                  {key === 'all' ? '全部' : key}
                </Button>
              ))}
            </div>
            <p className='text-xs text-muted-foreground'>
              可应用条目：{applicableCount}（需先在模型目录注册对应 public_id）
            </p>
          </div>

          <div className='overflow-x-auto rounded-md border'>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className='w-10'>应用</TableHead>
                  <TableHead>模型 ID</TableHead>
                  <TableHead>变更状态</TableHead>
                  <TableHead>当前上游成本（USD / 1M）</TableHead>
                  <TableHead>建议上游成本（USD / 1M）</TableHead>
                  <TableHead>建议客户价（含加价 USD / 1M）</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleItems.map((item) => {
                  const canApply = isApplicable(item)
                  const checked =
                    item.model_id !== null && selectedIds.has(item.model_id)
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
                        <div className='font-mono text-xs font-medium'>
                          {item.public_id}
                        </div>
                        {item.model_id === null && (
                          <Badge variant='outline' className='mt-1 text-[10px]'>
                            未在模型目录注册
                          </Badge>
                        )}
                        {item.reason && (
                          <div className='text-xs text-muted-foreground'>
                            原因：{item.reason}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          domain='pricingSyncStatus'
                          value={item.status}
                        />
                      </TableCell>
                      <TableCell className='font-mono text-xs'>
                        {formatRatePair(item.current_supplier_rates_usd)}
                      </TableCell>
                      <TableCell className='font-mono text-xs'>
                        {formatRatePair(item.proposed_supplier_rates_usd)}
                      </TableCell>
                      <TableCell className='font-mono text-xs font-medium'>
                        {formatRatePair(item.proposed_customer_rates_usd)}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </div>
  )
}
