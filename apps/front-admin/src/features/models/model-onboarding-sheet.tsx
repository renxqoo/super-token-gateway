import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { onboardingApi } from '@/api'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { cn } from '@gateway/console-ui/lib/utils'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Check, CheckCircle2, RefreshCw, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { type Channel } from '@/api/channels'
import {
  type OnboardingApplyResponse,
  type OnboardingItemInput,
  type OnboardingPreviewResponse,
} from '@/api/onboarding'
import { describeError } from '@/lib/api-error'
import {
  ModelOnboardingTable,
  type EditableCandidate,
} from './model-onboarding-table'

type StepStatus = 'done' | 'active' | 'pending'

function stepClass(status: StepStatus): string {
  if (status === 'done') {
    return 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)] font-medium'
  }
  if (status === 'active') {
    return 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-on-soft)] font-semibold'
  }
  return 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-muted)] font-medium'
}

export function ModelOnboardingSheet({
  open,
  onClose,
  channels,
}: {
  open: boolean
  onClose: () => void
  channels: readonly Channel[]
}) {
  const queryClient = useQueryClient()
  const [channelId, setChannelId] = useState(channels[0]?.id ?? '')
  const [search, setSearch] = useState('')
  const [candidates, setCandidates] = useState<EditableCandidate[]>([])
  const [preview, setPreview] = useState<OnboardingPreviewResponse | null>(null)
  const [applyResult, setApplyResult] =
    useState<OnboardingApplyResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  const discoverMutation = useMutation({
    mutationFn: () => {
      if (!channelId) throw new Error('请先选择目标渠道')
      return onboardingApi.discoverModels(channelId)
    },
    onSuccess: ({ data }) => {
      setCandidates(
        data.models.map((item) => ({
          ...item,
          selected: !item.route_exists,
          public_id: item.suggested_public_id,
          priority: 100,
          weight: 100,
        }))
      )
      setPreview(null)
      setApplyResult(null)
      setError(null)
      toast.success(`共发现 ${data.total} 个上游模型`)
    },
    onError: (err) => setError(describeError(err).message),
  })

  const selectedItems = useMemo<OnboardingItemInput[]>(() => {
    return candidates
      .filter((item) => item.selected)
      .map((item) => ({
        upstream_model_id: item.upstream_model_id,
        public_id: item.public_id.trim() || item.suggested_public_id,
        display_name: item.display_name,
        provider_family: item.provider_family,
        capabilities: item.capabilities,
        context_window: item.context_window,
        max_output_tokens: item.max_output_tokens,
        priority: item.priority,
        weight: item.weight,
      }))
  }, [candidates])

  const previewMutation = useMutation({
    mutationFn: () => {
      if (!channelId) throw new Error('请先选择目标渠道')
      if (selectedItems.length === 0) throw new Error('请至少勾选一个模型')
      return onboardingApi.previewOnboarding({
        channel_id: channelId,
        items: selectedItems,
      })
    },
    onSuccess: ({ data }) => {
      setPreview(data)
      setApplyResult(null)
      setError(null)
    },
    onError: (err) => setError(describeError(err).message),
  })

  const applyMutation = useMutation({
    mutationFn: () => {
      if (!channelId) throw new Error('请先选择目标渠道')
      if (selectedItems.length === 0) throw new Error('请至少勾选一个模型')
      return onboardingApi.applyOnboarding({
        channel_id: channelId,
        items: selectedItems,
      })
    },
    onSuccess: ({ data }) => {
      setApplyResult(data)
      setError(null)
      toast.success(
        `上架完成：新建模型 ${data.created_models} 个、路由 ${data.created_routes} 条`
      )
      void queryClient.invalidateQueries({ queryKey: ['admin-models'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-routes'] })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
    },
    onError: (err) => setError(describeError(err).message),
  })

  const filteredCandidates = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (!term) return candidates
    return candidates.filter(
      (item) =>
        item.upstream_model_id.toLowerCase().includes(term) ||
        item.public_id.toLowerCase().includes(term) ||
        item.display_name.toLowerCase().includes(term)
    )
  }, [candidates, search])

  function toggleAllFiltered(checked: boolean) {
    const visibleIds = new Set(
      filteredCandidates.map((item) => item.upstream_model_id)
    )
    setCandidates((prev) =>
      prev.map((item) =>
        visibleIds.has(item.upstream_model_id)
          ? { ...item, selected: checked }
          : item
      )
    )
    setPreview(null)
  }

  const steps: { label: string; status: StepStatus }[] = [
    {
      label: '① 选择渠道',
      status: candidates.length > 0 ? 'done' : 'active',
    },
    {
      label: '② 筛选与命名',
      status:
        preview || applyResult
          ? 'done'
          : candidates.length > 0
            ? 'active'
            : 'pending',
    },
    {
      label: '③ 差异预览',
      status: applyResult ? 'done' : preview ? 'active' : 'pending',
    },
    {
      label: '④ 确认上架',
      status: applyResult ? 'done' : 'pending',
    },
  ]

  return (
    <DetailSheet
      open={open}
      onClose={onClose}
      size='lg'
      className='sm:max-w-[620px]'
      title='一键发现并批量上架上游模型'
      description='自动拉取渠道上游可用模型目录，智能去重并批量生成公开模型与默认路由。'
      footer={
        candidates.length > 0 ? (
          <div className='flex w-full items-center justify-between gap-2'>
            <Button type='button' variant='outline' onClick={onClose}>
              关闭
            </Button>
            <div className='flex items-center gap-2'>
              <Button
                type='button'
                variant='outline'
                disabled={
                  selectedItems.length === 0 || previewMutation.isPending
                }
                onClick={() => previewMutation.mutate()}
              >
                {previewMutation.isPending ? '预览中…' : '预览差异'}
              </Button>
              <Button
                type='button'
                disabled={selectedItems.length === 0 || applyMutation.isPending}
                onClick={() => applyMutation.mutate()}
              >
                {applyMutation.isPending
                  ? '上架中…'
                  : `确认批量上架 (${selectedItems.length})`}
              </Button>
            </div>
          </div>
        ) : (
          <Button type='button' variant='outline' onClick={onClose}>
            关闭
          </Button>
        )
      }
    >
      <div className='grid grid-cols-2 gap-2 sm:grid-cols-4'>
        {steps.map((step) => (
          <div
            key={step.label}
            className={cn(
              'flex h-8 items-center justify-between gap-1 rounded-lg border px-2.5 text-[11.5px] whitespace-nowrap',
              stepClass(step.status)
            )}
          >
            <span>{step.label}</span>
            {step.status === 'done' && <Check className='size-3.5 shrink-0' />}
          </div>
        ))}
      </div>

      {error && (
        <Alert variant='destructive'>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {applyResult && (
        <div className='flex items-start gap-2.5 rounded-xl border border-[var(--status-success-border)] bg-[var(--status-success-bg)] px-4 py-3 text-[12.5px] text-[var(--status-success)]'>
          <CheckCircle2 className='mt-0.5 size-4 shrink-0' />
          <div>
            <div className='font-semibold'>批量上架已完成</div>
            <div className='font-mono-tabular mt-0.5 text-[12px]'>
              新建模型 {applyResult.created_models} 个 · 跳过已有模型{' '}
              {applyResult.skipped_models} 个 · 新建路由{' '}
              {applyResult.created_routes} 条 · 跳过已有路由{' '}
              {applyResult.skipped_routes} 条
            </div>
          </div>
        </div>
      )}

      <div className='flex flex-wrap items-end gap-2.5'>
        <div className='grid min-w-56 flex-1 gap-1.5'>
          <Label htmlFor='ob-channel' className='text-[12px]'>
            目标上游渠道
          </Label>
          <Select
            value={channelId}
            onValueChange={(value) => {
              setChannelId(value)
              setCandidates([])
              setPreview(null)
              setApplyResult(null)
            }}
          >
            <SelectTrigger id='ob-channel' className='w-full'>
              <SelectValue placeholder='选择渠道' />
            </SelectTrigger>
            <SelectContent>
              {channels.map((ch) => (
                <SelectItem key={ch.id} value={ch.id}>
                  {ch.name} ({ch.provider_preset})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button
          type='button'
          variant={candidates.length > 0 ? 'outline' : 'default'}
          disabled={!channelId || discoverMutation.isPending}
          onClick={() => discoverMutation.mutate()}
        >
          {candidates.length > 0 ? (
            <RefreshCw
              className={cn(
                'size-3.5 text-[var(--brand-text)]',
                discoverMutation.isPending && 'animate-spin'
              )}
            />
          ) : (
            <Sparkles className='size-4' />
          )}
          {discoverMutation.isPending
            ? '发现中…'
            : candidates.length > 0
              ? '重新发现'
              : '发现上游模型'}
        </Button>
      </div>

      {candidates.length === 0 && !discoverMutation.isPending && (
        <div className='token-well space-y-3.5 p-5'>
          <div className='flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]'>
            <Sparkles className='size-4 text-[var(--brand-text)]' />
            <span>批量上架流程说明</span>
          </div>
          <ol className='space-y-2.5 text-[12.5px] text-[var(--text-secondary)]'>
            <li className='flex items-start gap-2.5'>
              <span className='font-mono-tabular mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--brand-soft)] text-[11px] font-semibold text-[var(--brand-on-soft)]'>
                1
              </span>
              <span>
                选择目标上游渠道并点击「发现上游模型」，自动拉取该渠道可用模型列表。
              </span>
            </li>
            <li className='flex items-start gap-2.5'>
              <span className='font-mono-tabular mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--bg-surface-muted)] text-[11px] font-semibold text-[var(--text-secondary)]'>
                2
              </span>
              <span>
                筛选所需模型并按需修改建议公开
                ID，已存在的模型与路由会自动标识去重。
              </span>
            </li>
            <li className='flex items-start gap-2.5'>
              <span className='font-mono-tabular mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--bg-surface-muted)] text-[11px] font-semibold text-[var(--text-secondary)]'>
                3
              </span>
              <span>
                点击「预览差异」核对将新建的模型与路由数量，确认后一键原子上架。
              </span>
            </li>
          </ol>
        </div>
      )}

      {candidates.length > 0 && (
        <ModelOnboardingTable
          search={search}
          onSearchChange={setSearch}
          candidatesCount={candidates.length}
          selectedCount={selectedItems.length}
          filteredCandidates={filteredCandidates}
          preview={preview}
          onToggleAllFiltered={toggleAllFiltered}
          onToggleCandidate={(upstreamModelId, selected) => {
            setCandidates((prev) =>
              prev.map((c) =>
                c.upstream_model_id === upstreamModelId ? { ...c, selected } : c
              )
            )
            setPreview(null)
          }}
          onChangePublicId={(upstreamModelId, publicId) => {
            setCandidates((prev) =>
              prev.map((c) =>
                c.upstream_model_id === upstreamModelId
                  ? { ...c, public_id: publicId }
                  : c
              )
            )
            setPreview(null)
          }}
        />
      )}
    </DetailSheet>
  )
}
