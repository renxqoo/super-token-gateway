import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { onboardingApi } from '@/api'
import { CheckCircle2, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { type Channel } from '@/api/channels'
import {
  type DiscoveredChannelModel,
  type OnboardingApplyResponse,
  type OnboardingItemInput,
  type OnboardingPreviewResponse,
} from '@/api/onboarding'
import { describeError } from '@/lib/api-error'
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

type EditableCandidate = DiscoveredChannelModel & {
  selected: boolean
  public_id: string
  priority: number
  weight: number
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

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent className='w-full overflow-y-auto sm:max-w-3xl'>
        <SheetHeader>
          <SheetTitle>一键发现并批量上架上游模型</SheetTitle>
          <SheetDescription>
            从指定渠道发现上游可用模型列表，勾选待上架条目后预览差异并批量创建模型与路由。
          </SheetDescription>
        </SheetHeader>
        <div className='space-y-4 px-4 pb-6'>
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {applyResult && (
            <Alert>
              <CheckCircle2 className='size-4 text-emerald-600' />
              <AlertTitle>批量上架已完成</AlertTitle>
              <AlertDescription className='text-xs'>
                新建模型 {applyResult.created_models} 个 · 跳过已有模型{' '}
                {applyResult.skipped_models} 个 · 新建路由{' '}
                {applyResult.created_routes} 条 · 跳过已有路由{' '}
                {applyResult.skipped_routes} 条
              </AlertDescription>
            </Alert>
          )}

          <div className='flex flex-wrap items-end gap-3'>
            <div className='grid min-w-56 flex-1 gap-1.5'>
              <Label htmlFor='ob-channel'>目标上游渠道</Label>
              <Select
                value={channelId}
                onValueChange={(value) => {
                  setChannelId(value)
                  setCandidates([])
                  setPreview(null)
                  setApplyResult(null)
                }}
              >
                <SelectTrigger id='ob-channel'>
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
              disabled={!channelId || discoverMutation.isPending}
              onClick={() => discoverMutation.mutate()}
            >
              <Sparkles className='size-4' />
              {discoverMutation.isPending ? '发现中…' : '发现上游模型'}
            </Button>
          </div>

          {candidates.length > 0 && (
            <>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder='筛选上游模型 ID 或公开 ID…'
                  className='max-w-xs'
                />
                <div className='flex flex-wrap items-center gap-2'>
                  <Badge variant='secondary'>
                    已选 {selectedItems.length} / {candidates.length}
                  </Badge>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    onClick={() => toggleAllFiltered(true)}
                  >
                    全选当前
                  </Button>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    onClick={() => toggleAllFiltered(false)}
                  >
                    取消全选
                  </Button>
                </div>
              </div>

              <div className='max-h-80 overflow-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className='w-10'>选</TableHead>
                      <TableHead>上游模型 ID</TableHead>
                      <TableHead>建议公开 ID</TableHead>
                      <TableHead>状态</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredCandidates.map((item) => (
                      <TableRow key={item.upstream_model_id}>
                        <TableCell>
                          <Checkbox
                            aria-label={`选择模型 ${item.upstream_model_id}`}
                            checked={item.selected}
                            onCheckedChange={(checked) => {
                              setCandidates((prev) =>
                                prev.map((c) =>
                                  c.upstream_model_id === item.upstream_model_id
                                    ? { ...c, selected: Boolean(checked) }
                                    : c
                                )
                              )
                              setPreview(null)
                            }}
                          />
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          <div>{item.upstream_model_id}</div>
                          <div className='text-[11px] text-muted-foreground'>
                            {item.display_name} · {item.provider_family}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Input
                            value={item.public_id}
                            onChange={(event) => {
                              const nextVal = event.target.value
                              setCandidates((prev) =>
                                prev.map((c) =>
                                  c.upstream_model_id === item.upstream_model_id
                                    ? { ...c, public_id: nextVal }
                                    : c
                                )
                              )
                              setPreview(null)
                            }}
                            className='h-8 font-mono text-xs'
                          />
                        </TableCell>
                        <TableCell>
                          <div className='flex flex-wrap gap-1'>
                            {item.already_exists ? (
                              <Badge variant='outline'>模型已存在</Badge>
                            ) : (
                              <Badge variant='secondary'>新建模型</Badge>
                            )}
                            {item.route_exists && (
                              <Badge variant='outline'>路由已存在</Badge>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {preview && (
                <Alert>
                  <AlertTitle>差异预览</AlertTitle>
                  <AlertDescription className='text-xs'>
                    共提交 {preview.summary.total} 项：将新建模型{' '}
                    {preview.summary.to_create_models} 个（跳过已有{' '}
                    {preview.summary.existing_models} 个），新建路由{' '}
                    {preview.summary.to_create_routes} 条（跳过已有{' '}
                    {preview.summary.existing_routes} 条）。
                  </AlertDescription>
                </Alert>
              )}

              <div className='flex flex-wrap justify-end gap-2'>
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
                  disabled={
                    selectedItems.length === 0 || applyMutation.isPending
                  }
                  onClick={() => applyMutation.mutate()}
                >
                  {applyMutation.isPending
                    ? '上架中…'
                    : `确认批量上架 (${selectedItems.length})`}
                </Button>
              </div>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
