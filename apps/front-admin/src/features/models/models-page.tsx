import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { catalogApi, channelsApi } from '@/api'
import { Pencil, Plus, Search, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminModel, type ModelRoute } from '@/api/catalog'
import { describeError } from '@/lib/api-error'
import { atomsToDecimal } from '@/lib/money'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
import { ProviderBadge } from '@/components/display/provider-badge'
import { StatusBadge } from '@/components/display/status-badge'
import { TagList } from '@/components/display/tag-list'
import { DataTableCard } from '@/components/page/data-table-card'
import { FilterToolbar } from '@/components/page/filter-toolbar'
import { QueryContent } from '@/components/page/query-content'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { ModelFormDialog, RouteFormDialog } from './model-dialogs'
import { ModelOnboardingSheet } from './model-onboarding-sheet'

function familyBadgeVariant(
  family: string
): 'brand' | 'info' | 'success' | 'secondary' {
  const lower = family.toLowerCase()
  if (lower.includes('anthropic') || lower.includes('claude')) return 'brand'
  if (lower.includes('openai') || lower.includes('gpt')) return 'info'
  if (lower.includes('google') || lower.includes('gemini')) return 'success'
  return 'secondary'
}

export function ModelsPage() {
  const queryClient = useQueryClient()
  const rawSearch = useSearch({ strict: false }) as { tab?: string; q?: string }
  const isRoutesTab = rawSearch.tab === 'routes'
  const urlQuery = rawSearch.q ?? ''

  const [syncedUrlQuery, setSyncedUrlQuery] = useState(urlQuery)
  const [modelSearch, setModelSearch] = useState(urlQuery)
  if (urlQuery !== syncedUrlQuery) {
    setSyncedUrlQuery(urlQuery)
    setModelSearch(urlQuery)
  }
  const [familyFilter, setFamilyFilter] = useState('ALL')
  const [routeModelFilter, setRouteModelFilter] = useState('all')
  const [routeChannelFilter, setRouteChannelFilter] = useState('all')

  const [modelDialogOpen, setModelDialogOpen] = useState(false)
  const [editingModel, setEditingModel] = useState<AdminModel | null>(null)
  const [deletingModel, setDeletingModel] = useState<AdminModel | null>(null)
  const [onboardingOpen, setOnboardingOpen] = useState(false)

  const [routeDialogOpen, setRouteDialogOpen] = useState(false)
  const [editingRoute, setEditingRoute] = useState<ModelRoute | null>(null)
  const [deletingRoute, setDeletingRoute] = useState<ModelRoute | null>(null)

  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const channelsQuery = useQuery({
    queryKey: ['admin-channels'],
    queryFn: () => channelsApi.list(),
  })
  const routesQuery = useQuery({
    queryKey: ['admin-routes', routeModelFilter, routeChannelFilter],
    queryFn: () =>
      catalogApi.listRoutes({
        ...(routeModelFilter !== 'all' ? { model_id: routeModelFilter } : {}),
        ...(routeChannelFilter !== 'all'
          ? { channel_id: routeChannelFilter }
          : {}),
      }),
  })

  const models = useMemo(
    () => modelsQuery.data?.items ?? [],
    [modelsQuery.data?.items]
  )
  const channels = useMemo(
    () => channelsQuery.data?.items ?? [],
    [channelsQuery.data?.items]
  )
  const routesCount = routesQuery.data?.items.length ?? 0

  const modelMap = useMemo(
    () => new Map(models.map((item) => [item.id, item])),
    [models]
  )
  const channelMap = useMemo(
    () => new Map(channels.map((item) => [item.id, item])),
    [channels]
  )

  const deleteModelMutation = useMutation({
    mutationFn: (id: string) => catalogApi.deleteModel(id),
    onSuccess: () => {
      toast.success('模型已删除')
      setDeletingModel(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-models'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-routes'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const toggleRouteMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      catalogApi.updateRoute(id, { enabled }),
    onSuccess: () => {
      toast.success('路由状态已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-routes'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const deleteRouteMutation = useMutation({
    mutationFn: (id: string) => catalogApi.deleteRoute(id),
    onSuccess: () => {
      toast.success('路由已删除')
      setDeletingRoute(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-routes'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <>
      <TabbedPageLayout
        title='模型与路由'
        description='管理对外公开模型目录、操作白名单、上下文窗口与上游渠道多路路由。'
        defaultTab='models'
        actions={
          <>
            <Button
              type='button'
              variant={onboardingOpen ? 'soft' : 'outline'}
              disabled={channels.length === 0}
              onClick={() => setOnboardingOpen(true)}
            >
              <Sparkles className='size-4 text-[var(--brand-text)]' />
              一键发现批量上架
            </Button>
            {isRoutesTab ? (
              <Button
                disabled={models.length === 0 || channels.length === 0}
                onClick={() => {
                  setEditingRoute(null)
                  setRouteDialogOpen(true)
                }}
              >
                <Plus className='size-4' /> 新建路由
              </Button>
            ) : (
              <Button
                onClick={() => {
                  setEditingModel(null)
                  setModelDialogOpen(true)
                }}
              >
                <Plus className='size-4' /> 新建模型
              </Button>
            )}
          </>
        }
        tabs={[
          {
            value: 'models',
            label: '模型目录',
            badge: (
              <Badge
                variant={!isRoutesTab ? 'brand' : 'secondary'}
                className='font-mono-tabular px-1.5 py-0 text-[11px]'
              >
                {models.length}
              </Badge>
            ),
            content: (
              <QueryContent query={modelsQuery}>
                {({ items }) => {
                  const familyCounts = new Map<string, number>()
                  for (const item of items) {
                    const key = item.provider_family || 'other'
                    familyCounts.set(key, (familyCounts.get(key) ?? 0) + 1)
                  }
                  const topFamilies = [...familyCounts.entries()]
                    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                    .slice(0, 6)

                  const familyTabs = [
                    { key: 'ALL', label: '全部', count: items.length },
                    ...topFamilies.map(([family, count]) => ({
                      key: family,
                      label: family,
                      count,
                    })),
                  ]

                  const term = modelSearch.trim().toLowerCase()
                  const filtered = items.filter((item) => {
                    if (
                      familyFilter !== 'ALL' &&
                      item.provider_family !== familyFilter
                    ) {
                      return false
                    }
                    if (
                      term &&
                      !(
                        item.public_id.toLowerCase().includes(term) ||
                        item.display_name.toLowerCase().includes(term) ||
                        item.provider_family.toLowerCase().includes(term)
                      )
                    ) {
                      return false
                    }
                    return true
                  })

                  return (
                    <div className='space-y-4'>
                      <div className='flex flex-wrap items-center justify-between gap-3'>
                        <div
                          className='flex flex-wrap items-center gap-2'
                          role='group'
                          aria-label='模型家族筛选'
                        >
                          {familyTabs.map((item) => {
                            const active = familyFilter === item.key
                            return (
                              <button
                                key={item.key}
                                type='button'
                                aria-pressed={active}
                                onClick={() =>
                                  setFamilyFilter(
                                    item.key === 'ALL'
                                      ? 'ALL'
                                      : active
                                        ? 'ALL'
                                        : item.key
                                  )
                                }
                                className={cn(
                                  'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[12.5px] transition-colors',
                                  active
                                    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)] hover:text-[var(--text-primary)]'
                                )}
                              >
                                <span>{item.label}</span>
                                <span className='font-mono-tabular text-[11.5px] opacity-80'>
                                  {item.count}
                                </span>
                              </button>
                            )
                          })}
                        </div>
                        <div className='relative w-full sm:w-72'>
                          <Search
                            aria-hidden='true'
                            className='pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-[var(--text-muted)]'
                          />
                          <Input
                            value={modelSearch}
                            onChange={(event) =>
                              setModelSearch(event.target.value)
                            }
                            placeholder='搜索公开模型 ID 或展示名称…'
                            aria-label='搜索模型'
                            className='h-9 bg-[var(--bg-surface)] pl-8.5 text-[12.5px]'
                          />
                        </div>
                      </div>

                      <DataTableCard
                        isEmpty={filtered.length === 0}
                        emptyTitle='暂无匹配的模型记录'
                        emptyDescription={
                          items.length === 0
                            ? '点击右上角「新建模型」或「一键发现批量上架」导入上游模型。'
                            : '尝试更换模型家族或清空搜索关键词。'
                        }
                        emptyAction={
                          items.length > 0 ? (
                            <Button
                              size='sm'
                              variant='outline'
                              onClick={() => {
                                setFamilyFilter('ALL')
                                setModelSearch('')
                              }}
                            >
                              重置筛选
                            </Button>
                          ) : undefined
                        }
                        countLabel={`显示 ${filtered.length} / 共 ${items.length} 个模型`}
                      >
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>模型 ID / 名称</TableHead>
                              <TableHead>家族</TableHead>
                              <TableHead>能力与白名单</TableHead>
                              <TableHead className='text-right'>
                                上下文 / 最大输出
                              </TableHead>
                              <TableHead className='w-px text-right'>
                                状态 &amp; 操作
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {filtered.map((item) => {
                              const isEditing =
                                modelDialogOpen && editingModel?.id === item.id
                              return (
                                <TableRow
                                  key={item.id}
                                  data-state={
                                    isEditing ? 'selected' : undefined
                                  }
                                >
                                  <TableCell>
                                    <div className='flex items-center gap-2'>
                                      <ProviderBadge
                                        provider={
                                          item.provider_family || item.public_id
                                        }
                                      />
                                      <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                                        {item.public_id}
                                      </span>
                                    </div>
                                    <div className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
                                      {item.display_name}
                                    </div>
                                  </TableCell>
                                  <TableCell className='whitespace-nowrap'>
                                    <Badge
                                      variant={familyBadgeVariant(
                                        item.provider_family
                                      )}
                                    >
                                      {item.provider_family}
                                    </Badge>
                                  </TableCell>
                                  <TableCell>
                                    <div className='space-y-1'>
                                      <TagList values={item.capabilities} />
                                      {item.allowed_operations &&
                                        item.allowed_operations.length > 0 && (
                                          <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                                            白名单：
                                            {item.allowed_operations.join(
                                              ' · '
                                            )}
                                          </div>
                                        )}
                                    </div>
                                  </TableCell>
                                  <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap text-[var(--text-secondary)]'>
                                    {item.context_window.toLocaleString()} /{' '}
                                    {item.max_output_tokens.toLocaleString()}
                                  </TableCell>
                                  <TableCell className='w-px text-right whitespace-nowrap'>
                                    <div className='inline-flex items-center gap-2'>
                                      <StatusBadge
                                        domain='enabled'
                                        value={item.enabled}
                                        dot
                                      />
                                      <Button
                                        type='button'
                                        size='sm'
                                        variant='ghost'
                                        className='text-[var(--brand-text)]'
                                        aria-label={`编辑模型 ${item.public_id}`}
                                        onClick={() => {
                                          setEditingModel(item)
                                          setModelDialogOpen(true)
                                        }}
                                      >
                                        <Pencil className='size-3.5' />
                                        编辑
                                      </Button>
                                      <Button
                                        type='button'
                                        size='icon'
                                        variant='ghost'
                                        className='size-8 text-[var(--text-muted)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]'
                                        aria-label={`删除模型 ${item.public_id}`}
                                        onClick={() => setDeletingModel(item)}
                                      >
                                        <Trash2 className='size-4' />
                                      </Button>
                                    </div>
                                  </TableCell>
                                </TableRow>
                              )
                            })}
                          </TableBody>
                        </Table>
                      </DataTableCard>
                    </div>
                  )
                }}
              </QueryContent>
            ),
          },
          {
            value: 'routes',
            label: '模型路由',
            badge: (
              <Badge
                variant={isRoutesTab ? 'brand' : 'secondary'}
                className='font-mono-tabular px-1.5 py-0 text-[11px]'
              >
                {routesCount}
              </Badge>
            ),
            content: (
              <div className='space-y-4'>
                <FilterToolbar>
                  <Select
                    value={routeModelFilter}
                    onValueChange={setRouteModelFilter}
                  >
                    <SelectTrigger
                      aria-label='按模型筛选路由'
                      className='h-9 w-56 bg-[var(--bg-surface)] text-[12.5px]'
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
                    value={routeChannelFilter}
                    onValueChange={setRouteChannelFilter}
                  >
                    <SelectTrigger
                      aria-label='按渠道筛选路由'
                      className='h-9 w-56 bg-[var(--bg-surface)] text-[12.5px]'
                    >
                      <SelectValue placeholder='全部渠道' />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='all'>全部渠道</SelectItem>
                      {channels.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FilterToolbar>

                <QueryContent query={routesQuery}>
                  {({ items }) => (
                    <DataTableCard
                      isEmpty={items.length === 0}
                      emptyTitle='暂无模型路由映射'
                      emptyDescription='点击右上角「新建路由」或「一键发现批量上架」为对外模型绑定上游渠道。'
                      countLabel={`共 ${items.length} 条路由`}
                    >
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>对外模型</TableHead>
                            <TableHead>目标渠道</TableHead>
                            <TableHead>上游模型 ID &amp; 策略标签</TableHead>
                            <TableHead className='text-right'>
                              优先级 / 权重
                            </TableHead>
                            <TableHead>启用</TableHead>
                            <TableHead className='w-px text-right'>
                              操作
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {items.map((route) => {
                            const model = modelMap.get(route.model_id)
                            const channel = channelMap.get(route.channel_id)
                            const conversionMode =
                              route.request_policy?.conversion_mode
                            const subsidy = route.fallback_subsidy_policy
                            const subsidyCap =
                              subsidy?.enabled &&
                              subsidy.max_subsidy_per_request_atoms
                                ? atomsToDecimal(
                                    subsidy.max_subsidy_per_request_atoms,
                                    'USD'
                                  )
                                : null
                            return (
                              <TableRow key={route.id}>
                                <TableCell className='whitespace-nowrap'>
                                  <div className='flex items-center gap-2'>
                                    <ProviderBadge
                                      provider={
                                        model?.provider_family ??
                                        channel?.provider_preset
                                      }
                                    />
                                    <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                                      {model?.public_id ?? route.model_id}
                                    </span>
                                  </div>
                                </TableCell>
                                <TableCell>
                                  {channel ? (
                                    <div className='flex items-center gap-2'>
                                      <span className='font-medium text-[var(--text-primary)]'>
                                        {channel.name}
                                      </span>
                                      <Badge
                                        variant='outline'
                                        className='font-mono-tabular text-[11px]'
                                      >
                                        {channel.provider_preset}
                                      </Badge>
                                    </div>
                                  ) : (
                                    <span className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
                                      {route.channel_id}
                                    </span>
                                  )}
                                </TableCell>
                                <TableCell>
                                  <div className='font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]'>
                                    {route.upstream_model_id}
                                  </div>
                                  <div className='mt-1 flex flex-wrap items-center gap-1.5'>
                                    {conversionMode === 'strict' && (
                                      <Badge
                                        variant='brand'
                                        className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                                      >
                                        strict
                                      </Badge>
                                    )}
                                    {conversionMode === 'compat' && (
                                      <Badge
                                        variant='info'
                                        className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                                      >
                                        compat
                                      </Badge>
                                    )}
                                    {route.operations &&
                                      route.operations.length > 0 && (
                                        <Badge
                                          variant='secondary'
                                          className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                                        >
                                          {route.operations.join(', ')}
                                        </Badge>
                                      )}
                                    {subsidy?.enabled && (
                                      <Badge
                                        variant='warning'
                                        className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                                      >
                                        {subsidyCap
                                          ? `回退补贴 ≤$${subsidyCap}`
                                          : '回退补贴'}
                                      </Badge>
                                    )}
                                  </div>
                                </TableCell>
                                <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap text-[var(--text-secondary)]'>
                                  P{route.priority} · W{route.weight}
                                </TableCell>
                                <TableCell className='whitespace-nowrap'>
                                  <div className='flex items-center gap-2'>
                                    <Switch
                                      aria-label={`切换路由 ${route.upstream_model_id} 启用状态`}
                                      checked={route.enabled}
                                      disabled={toggleRouteMutation.isPending}
                                      onCheckedChange={(checked) =>
                                        toggleRouteMutation.mutate({
                                          id: route.id,
                                          enabled: checked,
                                        })
                                      }
                                    />
                                    <StatusBadge
                                      domain='enabled'
                                      value={route.enabled}
                                      dot
                                    />
                                  </div>
                                </TableCell>
                                <TableCell className='w-px text-right whitespace-nowrap'>
                                  <div className='inline-flex items-center gap-1'>
                                    <Button
                                      type='button'
                                      size='sm'
                                      variant='ghost'
                                      className='text-[var(--brand-text)]'
                                      aria-label='编辑路由'
                                      onClick={() => {
                                        setEditingRoute(route)
                                        setRouteDialogOpen(true)
                                      }}
                                    >
                                      <Pencil className='size-3.5' />
                                      编辑
                                    </Button>
                                    <Button
                                      type='button'
                                      size='icon'
                                      variant='ghost'
                                      className='size-8 text-[var(--text-muted)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]'
                                      aria-label='删除路由'
                                      onClick={() => setDeletingRoute(route)}
                                    >
                                      <Trash2 className='size-4' />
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
              </div>
            ),
          },
        ]}
      />

      {onboardingOpen && (
        <ModelOnboardingSheet
          open={onboardingOpen}
          onClose={() => setOnboardingOpen(false)}
          channels={channels}
        />
      )}

      {modelDialogOpen && (
        <ModelFormDialog
          key={editingModel?.id ?? 'new'}
          open={modelDialogOpen}
          onClose={() => setModelDialogOpen(false)}
          model={editingModel}
        />
      )}

      {routeDialogOpen && (
        <RouteFormDialog
          key={editingRoute?.id ?? 'new'}
          open={routeDialogOpen}
          onClose={() => setRouteDialogOpen(false)}
          route={editingRoute}
          models={models}
          channels={channels}
        />
      )}

      <ConfirmDialog
        open={Boolean(deletingModel)}
        onOpenChange={(open) => !open && setDeletingModel(null)}
        title='删除模型'
        desc={`确定删除模型「${deletingModel?.public_id ?? ''}」？关联的路由与定价版本也将受影响。`}
        cancelBtnText='取消'
        confirmText='确认删除'
        destructive
        isLoading={deleteModelMutation.isPending}
        handleConfirm={() =>
          deletingModel && deleteModelMutation.mutate(deletingModel.id)
        }
      />

      <ConfirmDialog
        open={Boolean(deletingRoute)}
        onOpenChange={(open) => !open && setDeletingRoute(null)}
        title='删除模型路由'
        desc={`确定删除指向「${deletingRoute?.upstream_model_id ?? ''}」的路由？`}
        cancelBtnText='取消'
        confirmText='确认删除'
        destructive
        isLoading={deleteRouteMutation.isPending}
        handleConfirm={() =>
          deletingRoute && deleteRouteMutation.mutate(deletingRoute.id)
        }
      />
    </>
  )
}
