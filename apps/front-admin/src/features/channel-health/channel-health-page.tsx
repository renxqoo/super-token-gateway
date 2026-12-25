import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { channelHealthApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@gateway/console-ui/ui/tabs'
import {
  type ChannelHealthEventType,
  type ChannelHealthSummaryItem,
} from '@/api/channel-health'
import { type KeysetCursor } from '@/api/shared'
import { PageLayout } from '@/components/page/page-layout'
import { ChannelHealthDrawer } from './channel-health-drawer'
import {
  countAlertHealthEvents,
  countRouteFamilies,
  filterHealthChannels,
  filterHealthRoutes,
  normalizeTab,
  normalizeWindow,
} from './channel-health-filters'
import {
  buildFallbackRoutesFromChannels,
  deriveSummaryCounts,
  formatRefreshTimestamp,
  isChannelStandby,
  resolveEffectiveChannelStatus,
  type EffectiveChannelHealthStatus,
  type ModelFamilyKey,
} from './channel-health-format'
import { ChannelHealthRefreshControls } from './channel-health-refresh-controls'
import { ChannelSlaCardGrid } from './channel-health-status-board'
import {
  ChannelHealthEventsSection,
  ChannelHealthMatrixTable,
} from './channel-health-tables'
import { ChannelHealthToolbar } from './channel-health-toolbar'
import { RuntimeOverrideDialog } from './runtime-override-dialog'
import { useChannelHealthActions } from './use-channel-health-actions'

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
  const urlChannelId =
    typeof rawSearch.channel_id === 'string' &&
    rawSearch.channel_id.trim().length > 0
      ? rawSearch.channel_id
      : null

  const navigate = useNavigate()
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
  const [syncedUrlChannelId, setSyncedUrlChannelId] = useState<string | null>(
    urlChannelId
  )
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(
    urlChannelId
  )
  if (urlChannelId !== syncedUrlChannelId) {
    setSyncedUrlChannelId(urlChannelId)
    setSelectedChannelId(urlChannelId)
  }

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
    enabled: activeTab === 'events',
    refetchInterval: activeTab === 'events' ? refreshMs : false,
    retry: false,
  })

  const { probeMutation, resetCircuitMutation } = useChannelHealthActions({
    onResetComplete: () => setResetTarget(null),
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
  const eventsItems = useMemo(
    () => eventsQuery.data?.items ?? [],
    [eventsQuery.data?.items]
  )
  const alertEventsCount = useMemo(
    () => countAlertHealthEvents(eventsItems),
    [eventsItems]
  )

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

  function handleCloseDrawer() {
    setSelectedChannelId(null)
    if (urlChannelId) {
      void navigate({
        to: '.',
        search: ((prev: Record<string, unknown>) => {
          const updated = { ...prev }
          delete updated.channel_id
          return updated
        }) as never,
      })
    }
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
            if (activeTab === 'events') {
              void eventsQuery.refetch()
            }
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
              {eventsQuery.data && (
                <Badge
                  variant={alertEventsCount > 0 ? 'warning' : 'secondary'}
                  className='font-mono-tabular px-1.5 py-0 text-[11px]'
                >
                  {alertEventsCount > 0 ? alertEventsCount : eventsItems.length}
                </Badge>
              )}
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
                const familyCounts = countRouteFamilies(allRoutes)
                const presetOptions = Array.from(
                  new Set(channels.map((ch) => ch.provider_preset))
                ).sort()
                const modelOptions = Array.from(
                  new Set(allRoutes.map((r) => r.model))
                ).sort()

                const filterState = {
                  showDisabled,
                  familyFilter,
                  presetFilter,
                  channelFilter,
                  statusFilter,
                  sampleFilter,
                  keyword,
                }
                const filteredRoutes = filterHealthRoutes(
                  allRoutes,
                  filterState
                )
                const filteredChannels = filterHealthChannels(
                  channels,
                  filterState
                )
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
        onClose={handleCloseDrawer}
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
