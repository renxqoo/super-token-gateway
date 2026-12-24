import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { channelHealthApi } from '@/api'
import { RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import {
  type ChannelHealthEventType,
  type ChannelHealthSummaryItem,
  type ChannelHealthWindow,
} from '@/api/channel-health'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { ChannelHealthDrawer } from './channel-health-drawer'
import {
  buildFallbackRoutesFromChannels,
  computeRefreshCountdownSec,
  deriveSummaryCounts,
  formatRefreshTimestamp,
  inferModelFamily,
  isChannelStandby,
  isRouteStandby,
  resolveEffectiveChannelStatus,
  type EffectiveChannelHealthStatus,
  type ModelFamilyKey,
} from './channel-health-format'
import { ChannelSlaCardGrid } from './channel-health-status-board'
import {
  ChannelHealthEventsSection,
  ChannelHealthMatrixTable,
} from './channel-health-tables'
import { ChannelHealthToolbar } from './channel-health-toolbar'
import { RuntimeOverrideDialog } from './runtime-override-dialog'

const REFRESH_OPTIONS: { value: number | false; label: string }[] = [
  { value: 10_000, label: '10s' },
  { value: 30_000, label: '30s' },
  { value: false, label: '手动' },
]

type HealthBoardTab = 'cards' | 'matrix' | 'events'

function normalizeWindow(raw: string | undefined): ChannelHealthWindow {
  if (
    raw === '15m' ||
    raw === '1h' ||
    raw === '6h' ||
    raw === '24h' ||
    raw === '7d'
  ) {
    return raw
  }
  return '1h'
}

function normalizeTab(raw: string | undefined): HealthBoardTab {
  if (raw === 'matrix' || raw === 'events') return raw
  return 'cards'
}

function ChannelHealthRefreshControls({
  refreshMs,
  lastRefreshedAt,
  isFetching,
  onRefreshMsChange,
  onRefresh,
}: {
  refreshMs: number | false
  lastRefreshedAt: number
  isFetching: boolean
  onRefreshMsChange: (value: number | false) => void
  onRefresh: () => void
}) {
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (refreshMs === false || lastRefreshedAt <= 0) return
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 1_000)
    return () => window.clearInterval(timer)
  }, [refreshMs, lastRefreshedAt])

  const countdownSec = computeRefreshCountdownSec(
    lastRefreshedAt,
    refreshMs,
    Math.max(nowMs, lastRefreshedAt)
  )
  const refreshButtonLabel = isFetching
    ? '刷新中…'
    : countdownSec !== null
      ? `刷新 ${countdownSec}s`
      : '立即刷新'

  return (
    <div className='flex flex-wrap items-center gap-2.5'>
      <div
        className='inline-flex h-9 items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
        role='group'
        aria-label='自动刷新频率'
      >
        {REFRESH_OPTIONS.map((opt) => (
          <button
            key={String(opt.value)}
            type='button'
            aria-pressed={refreshMs === opt.value}
            onClick={() => {
              onRefreshMsChange(opt.value)
              setNowMs(Date.now())
            }}
            className={cn(
              'font-mono-tabular h-full rounded-md px-2.5 text-[12px] transition-colors',
              refreshMs === opt.value
                ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-semibold text-[var(--brand-text)] shadow-2xs'
                : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>
      <Button
        variant='outline'
        size='default'
        className='font-mono-tabular min-w-[96px] text-[12.5px]'
        disabled={isFetching}
        onClick={() => {
          setNowMs(Date.now())
          onRefresh()
        }}
      >
        <RefreshCw
          className={cn(
            'size-3.5 text-[var(--brand-text)]',
            isFetching && 'animate-spin'
          )}
        />
        {refreshButtonLabel}
      </Button>
    </div>
  )
}

export function ChannelHealthPage() {
  const rawSearch = useSearch({ strict: false }) as {
    window?: string
    model?: string
    channel_id?: string
    tab?: string
  }
  const activeWindow = normalizeWindow(
    typeof rawSearch.window === 'string' ? rawSearch.window : undefined
  )
  const searchModel =
    typeof rawSearch.model === 'string' && rawSearch.model.trim().length > 0
      ? rawSearch.model
      : undefined
  const activeTab = normalizeTab(
    typeof rawSearch.tab === 'string' ? rawSearch.tab : undefined
  )

  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [refreshMs, setRefreshMs] = useState<number | false>(30_000)
  const [familyFilter, setFamilyFilter] = useState<'ALL' | ModelFamilyKey>(
    'ALL'
  )
  const [presetFilter, setPresetFilter] = useState('ALL')
  const [channelFilter, setChannelFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState<
    'ALL' | EffectiveChannelHealthStatus
  >('ALL')
  const [sampleFilter, setSampleFilter] = useState<'ALL' | 'SAMPLED' | 'EMPTY'>(
    'ALL'
  )
  const [showDisabled, setShowDisabled] = useState(true)
  const [keyword, setKeyword] = useState('')
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(
    typeof rawSearch.channel_id === 'string' ? rawSearch.channel_id : null
  )
  const [overrideTarget, setOverrideTarget] =
    useState<ChannelHealthSummaryItem | null>(null)
  const [resetTarget, setResetTarget] =
    useState<ChannelHealthSummaryItem | null>(null)
  const [eventTypeFilter, setEventTypeFilter] = useState<
    'ALL' | ChannelHealthEventType
  >('ALL')
  const [eventCursorStack, setEventCursorStack] = useState<
    (KeysetCursor | null)[]
  >([null])

  const currentEventCursor =
    eventCursorStack[eventCursorStack.length - 1] ?? null

  const summaryQuery = useQuery({
    queryKey: ['admin-channel-health-summary', activeWindow, searchModel],
    queryFn: () =>
      channelHealthApi.getSummary({
        window: activeWindow,
        ...(searchModel ? { model: searchModel } : {}),
      }),
    refetchInterval: refreshMs,
  })

  const eventsQuery = useQuery({
    queryKey: [
      'admin-channel-health-events',
      channelFilter,
      eventTypeFilter,
      currentEventCursor,
    ],
    queryFn: () =>
      channelHealthApi.listEvents({
        ...(channelFilter !== 'ALL' ? { channel_id: channelFilter } : {}),
        ...(eventTypeFilter !== 'ALL' ? { event_type: eventTypeFilter } : {}),
        limit: 20,
        ...(currentEventCursor
          ? {
              before_created_at: currentEventCursor.before_created_at,
              before_id: currentEventCursor.before_id,
            }
          : {}),
      }),
    refetchInterval: activeTab === 'events' ? refreshMs : false,
    retry: false,
  })

  const invalidateAll = () => {
    void queryClient.invalidateQueries({
      queryKey: ['admin-channel-health-summary'],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-channel-health-events'],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-channel-health-drawer-events'],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-channel-health-timeseries'],
    })
    void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
  }

  const probeMutation = useMutation({
    mutationFn: (channel: ChannelHealthSummaryItem) =>
      channelHealthApi.testChannel(channel.channel_id, { mode: 'models' }),
    onSuccess: ({ data }, channel) => {
      if (data.ok) {
        toast.success(
          `${channel.channel_name} 连通性正常（HTTP ${data.http_status ?? 200} · ${data.latency_ms}ms${data.models_count != null ? ` · ${data.models_count} 模型` : ''}）`
        )
      } else {
        toast.warning(
          `${channel.channel_name} 探测异常：${data.error_message ?? data.error_code ?? `HTTP ${data.http_status ?? 'ERR'}`}`
        )
      }
      invalidateAll()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const resetCircuitMutation = useMutation({
    mutationFn: (channel: ChannelHealthSummaryItem) =>
      channelHealthApi.resetCircuit(channel.channel_id),
    onSuccess: ({ data }, channel) => {
      toast.success(
        `${channel.channel_name} 熔断已解除，重置 ${data.reset_keys} 个密钥冷却状态（配置纪元 #${data.config_epoch}）`
      )
      setResetTarget(null)
      invalidateAll()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const lastRefreshedAt = summaryQuery.dataUpdatedAt
  const headerDescription =
    lastRefreshedAt > 0
      ? `上次刷新 ${formatRefreshTimestamp(lastRefreshedAt)} · 实时路由完成率、时间片红绿状态条、密钥冷却与自动切流监控。`
      : '实时路由完成率、时间片红绿状态条、密钥冷却与自动切流监控。'

  const selectedChannel = useMemo(
    () =>
      summaryQuery.data?.items.find(
        (item) => item.channel_id === selectedChannelId
      ) ?? null,
    [summaryQuery.data, selectedChannelId]
  )

  const channelNameById = useMemo(
    () =>
      new Map(
        (summaryQuery.data?.items ?? []).map((item) => [
          item.channel_id,
          item.channel_name,
        ])
      ),
    [summaryQuery.data]
  )

  const channelsCount = summaryQuery.data?.items.length ?? 0
  const routesCount = useMemo(() => {
    if (!summaryQuery.data) return 0
    return summaryQuery.data.routes && summaryQuery.data.routes.length > 0
      ? summaryQuery.data.routes.length
      : summaryQuery.data.items.length
  }, [summaryQuery.data])
  const eventsCount = eventsQuery.data?.items.length ?? 0

  function handleTabChange(next: string) {
    const nextTab = normalizeTab(next)
    void navigate({
      to: '.',
      search: ((prev: Record<string, unknown>) => {
        const updated = { ...prev }
        if (nextTab === 'cards') {
          delete updated.tab
        } else {
          updated.tab = nextTab
        }
        return updated
      }) as never,
    })
  }

  return (
    <PageLayout
      title='渠道 SLA 健康看板'
      description={headerDescription}
      actions={
        <ChannelHealthRefreshControls
          refreshMs={refreshMs}
          lastRefreshedAt={lastRefreshedAt}
          isFetching={summaryQuery.isFetching}
          onRefreshMsChange={setRefreshMs}
          onRefresh={() => {
            void summaryQuery.refetch()
            void eventsQuery.refetch()
          }}
        />
      }
    >
      <Tabs value={activeTab} onValueChange={handleTabChange} className='gap-5'>
        <div className='flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)]'>
          <TabsList
            variant='underline'
            aria-label='健康看板视图'
            className='w-auto border-b-0'
          >
            <TabsTrigger value='cards'>
              <span>路由卡片墙</span>
              <Badge
                variant={activeTab === 'cards' ? 'brand' : 'secondary'}
                className='font-mono-tabular px-1.5 py-0 text-[11px]'
              >
                {routesCount}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value='matrix'>
              <span>实时健康矩阵</span>
              <Badge
                variant={activeTab === 'matrix' ? 'brand' : 'secondary'}
                className='font-mono-tabular px-1.5 py-0 text-[11px]'
              >
                {channelsCount}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value='events'>
              <span>健康与探测事件</span>
              <Badge
                variant={eventsCount > 0 ? 'warning' : 'secondary'}
                className='font-mono-tabular px-1.5 py-0 text-[11px]'
              >
                {eventsCount}
              </Badge>
            </TabsTrigger>
          </TabsList>
          <span className='hidden pb-2 text-[12px] text-[var(--text-muted)] lg:inline'>
            点击任意卡片或渠道行进入 SLA 趋势与密钥池明细抽屉
          </span>
        </div>

        {(activeTab === 'cards' || activeTab === 'matrix') && (
          <TabsContent value={activeTab}>
            <QueryContent query={summaryQuery}>
              {(data) => {
                const channels = data.items
                const allRoutes =
                  data.routes && data.routes.length > 0
                    ? data.routes
                    : buildFallbackRoutesFromChannels(channels)
                const counts =
                  data.summary_counts ?? deriveSummaryCounts(channels)

                const familyCounts: Record<ModelFamilyKey, number> = {
                  Claude: 0,
                  GPT: 0,
                  Gemini: 0,
                  DeepSeek: 0,
                  Other: 0,
                }
                for (const item of allRoutes) {
                  familyCounts[
                    inferModelFamily(item.model, item.provider_preset)
                  ] += 1
                }

                const presetOptions = Array.from(
                  new Set(channels.map((ch) => ch.provider_preset))
                ).sort()
                const modelOptions = Array.from(
                  new Set(allRoutes.map((r) => r.model))
                ).sort()

                const normalizedKeyword = keyword.trim().toLowerCase()
                const filteredRoutes = allRoutes.filter((item) => {
                  if (!showDisabled && !item.enabled) return false
                  if (
                    familyFilter !== 'ALL' &&
                    inferModelFamily(item.model, item.provider_preset) !==
                      familyFilter
                  ) {
                    return false
                  }
                  if (
                    presetFilter !== 'ALL' &&
                    item.provider_preset !== presetFilter
                  ) {
                    return false
                  }
                  if (
                    channelFilter !== 'ALL' &&
                    item.channel_id !== channelFilter
                  ) {
                    return false
                  }
                  if (statusFilter !== 'ALL') {
                    const effectiveRouteStatus = isRouteStandby(item)
                      ? 'standby'
                      : item.status
                    if (effectiveRouteStatus !== statusFilter) {
                      return false
                    }
                  }
                  if (sampleFilter === 'SAMPLED' && item.attempts_total === 0) {
                    return false
                  }
                  if (sampleFilter === 'EMPTY' && item.attempts_total > 0) {
                    return false
                  }
                  if (
                    normalizedKeyword &&
                    !`${item.model} ${item.channel_name} ${item.provider_preset} ${item.upstream_model}`
                      .toLowerCase()
                      .includes(normalizedKeyword)
                  ) {
                    return false
                  }
                  return true
                })

                const filteredChannels = channels.filter((ch) => {
                  if (!showDisabled && !ch.enabled) return false
                  if (
                    presetFilter !== 'ALL' &&
                    ch.provider_preset !== presetFilter
                  ) {
                    return false
                  }
                  if (
                    channelFilter !== 'ALL' &&
                    ch.channel_id !== channelFilter
                  ) {
                    return false
                  }
                  if (
                    statusFilter !== 'ALL' &&
                    resolveEffectiveChannelStatus(ch) !== statusFilter
                  ) {
                    return false
                  }
                  const chAttempts =
                    ch.attempts_total ?? ch.metrics.request_count
                  if (sampleFilter === 'SAMPLED' && chAttempts === 0) {
                    return false
                  }
                  if (sampleFilter === 'EMPTY' && chAttempts > 0) return false
                  if (
                    normalizedKeyword &&
                    !`${ch.channel_name} ${ch.provider_preset}`
                      .toLowerCase()
                      .includes(normalizedKeyword)
                  ) {
                    return false
                  }
                  return true
                })

                const sampledCount =
                  data.overall?.sampled_routes ??
                  allRoutes.filter((r) => r.attempts_total > 0).length
                const standbyCount = channels.filter(isChannelStandby).length
                const verifiedHealthyCount =
                  channels.length > 0
                    ? channels.filter(
                        (ch) => resolveEffectiveChannelStatus(ch) === 'healthy'
                      ).length
                    : counts.healthy

                return (
                  <div className='space-y-5'>
                    <ChannelHealthToolbar
                      channels={channels}
                      totalRoutes={allRoutes.length}
                      filteredRoutesCount={filteredRoutes.length}
                      filteredChannelsCount={filteredChannels.length}
                      sampledCount={sampledCount}
                      verifiedHealthyCount={verifiedHealthyCount}
                      standbyCount={standbyCount}
                      counts={counts}
                      overall={data.overall}
                      familyCounts={familyCounts}
                      presetOptions={presetOptions}
                      modelOptions={modelOptions}
                      activeWindow={activeWindow}
                      searchModel={searchModel}
                      familyFilter={familyFilter}
                      presetFilter={presetFilter}
                      channelFilter={channelFilter}
                      statusFilter={statusFilter}
                      sampleFilter={sampleFilter}
                      keyword={keyword}
                      showDisabled={showDisabled}
                      activeTab={activeTab}
                      onFamilyFilterChange={setFamilyFilter}
                      onPresetFilterChange={setPresetFilter}
                      onChannelFilterChange={(next) => {
                        setChannelFilter(next)
                        setEventCursorStack([null])
                      }}
                      onModelChange={(next) =>
                        void navigate({
                          to: '.',
                          search: ((prev: Record<string, unknown>) => ({
                            ...prev,
                            model: next,
                          })) as never,
                        })
                      }
                      onStatusFilterChange={setStatusFilter}
                      onSampleFilterChange={setSampleFilter}
                      onWindowChange={(next) =>
                        void navigate({
                          to: '.',
                          search: ((prev: Record<string, unknown>) => ({
                            ...prev,
                            window: next,
                          })) as never,
                        })
                      }
                      onKeywordChange={setKeyword}
                      onShowDisabledChange={setShowDisabled}
                    />

                    {activeTab === 'cards' ? (
                      <ChannelSlaCardGrid
                        routes={filteredRoutes}
                        window={activeWindow}
                        onSelectChannel={(id) => setSelectedChannelId(id)}
                      />
                    ) : (
                      <ChannelHealthMatrixTable
                        channels={filteredChannels}
                        selectedChannelId={selectedChannelId}
                        probePending={probeMutation.isPending}
                        resetPending={resetCircuitMutation.isPending}
                        onSelectChannel={(id) => setSelectedChannelId(id)}
                        onProbe={(ch) => probeMutation.mutate(ch)}
                        onReset={(ch) => setResetTarget(ch)}
                        onOpenOverride={(ch) => setOverrideTarget(ch)}
                      />
                    )}
                  </div>
                )
              }}
            </QueryContent>
          </TabsContent>
        )}

        {activeTab === 'events' && (
          <TabsContent value='events'>
            <ChannelHealthEventsSection
              eventsQuery={eventsQuery}
              eventTypeFilter={eventTypeFilter}
              channelFilter={channelFilter}
              channels={summaryQuery.data?.items ?? []}
              canGoPrev={eventCursorStack.length > 1}
              channelNameById={channelNameById}
              onEventTypeFilterChange={(next) => {
                setEventTypeFilter(next)
                setEventCursorStack([null])
              }}
              onChannelFilterChange={(next) => {
                setChannelFilter(next)
                setEventCursorStack([null])
              }}
              onPrevPage={() =>
                setEventCursorStack((prev) =>
                  prev.length > 1 ? prev.slice(0, -1) : prev
                )
              }
              onNextPage={(cursor) =>
                setEventCursorStack((prev) => [...prev, cursor])
              }
              onSelectChannel={(id) => setSelectedChannelId(id)}
            />
          </TabsContent>
        )}
      </Tabs>

      <ChannelHealthDrawer
        channel={selectedChannel}
        window={activeWindow}
        model={searchModel}
        probePending={probeMutation.isPending}
        resetPending={resetCircuitMutation.isPending}
        onProbe={(ch) => probeMutation.mutate(ch)}
        onReset={(ch) => setResetTarget(ch)}
        onOpenOverride={(ch) => setOverrideTarget(ch)}
        onClose={() => setSelectedChannelId(null)}
      />

      {overrideTarget && (
        <RuntimeOverrideDialog
          key={overrideTarget.channel_id}
          item={overrideTarget}
          onClose={() => setOverrideTarget(null)}
        />
      )}

      <ConfirmDialog
        open={Boolean(resetTarget)}
        onOpenChange={(open) => !open && setResetTarget(null)}
        title='确认解除渠道熔断'
        desc={`确认手动解除渠道「${resetTarget?.channel_name ?? ''}」的熔断并恢复路由？此操作将同时重置该渠道下所有密钥的冷却状态。`}
        cancelBtnText='取消'
        confirmText='确认解除熔断'
        destructive
        isLoading={resetCircuitMutation.isPending}
        handleConfirm={() =>
          resetTarget && resetCircuitMutation.mutate(resetTarget)
        }
      />
    </PageLayout>
  )
}
