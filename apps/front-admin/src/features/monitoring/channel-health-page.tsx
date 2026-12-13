import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi } from '@/api'
import { toast } from 'sonner'
import {
  type ChannelHealthEvent,
  type ChannelHealthSummaryItem,
  type RouteQuarantine,
  type ChannelHealthWindow,
} from '@/api/parity'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, RowActions } from '@/components/resource-table'
import { ChannelHealthDrawer } from './channel-health-drawer'
import {
  buildFallbackRoutesFromChannels,
  computeRefreshCountdownSec,
  describeChannelRuntimeState,
  formatLatencyMs,
  formatPercent,
  formatRefreshTimestamp,
  formatSubsidyLossByCurrency,
  formatTps,
  healthEventTypeLabel,
  inferModelFamily,
  type ModelFamilyKey,
} from './channel-health-format'
import { ChannelSlaCardGrid } from './channel-health-status-board'
import { RuntimeOverrideDialog } from './runtime-override-dialog'

const windows: { value: ChannelHealthWindow; label: string }[] = [
  { value: '15m', label: '近 15 分钟' },
  { value: '1h', label: '近 1 小时' },
  { value: '6h', label: '近 6 小时' },
  { value: '24h', label: '近 24 小时' },
  { value: '7d', label: '近 7 天' },
]

const refreshOptions: { value: number | false; label: string }[] = [
  { value: 10_000, label: '10s' },
  { value: 30_000, label: '30s' },
  { value: false, label: '手动' },
]

const familyOrder: ModelFamilyKey[] = ['Claude', 'GPT', 'Gemini', 'Other']

const familyPillTone: Record<ModelFamilyKey, string> = {
  Claude:
    'bg-orange-100/90 text-orange-800 hover:bg-orange-200/80 dark:bg-orange-950/70 dark:text-orange-200',
  GPT: 'bg-sky-100/90 text-sky-800 hover:bg-sky-200/80 dark:bg-sky-950/70 dark:text-sky-200',
  Gemini:
    'bg-violet-100/90 text-violet-800 hover:bg-violet-200/80 dark:bg-violet-950/70 dark:text-violet-200',
  Other:
    'bg-emerald-100/90 text-emerald-800 hover:bg-emerald-200/80 dark:bg-emerald-950/70 dark:text-emerald-200',
}

const familyLabel: Record<ModelFamilyKey, string> = {
  Claude: 'Claude',
  GPT: 'GPT',
  Gemini: 'Gemini',
  Other: '其他',
}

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

export function ChannelHealthPage() {
  const rawSearch = useSearch({ strict: false }) as {
    window?: string
    model?: string
    channel_id?: string
  }
  const search = {
    window: typeof rawSearch.window === 'string' ? rawSearch.window : undefined,
    model: typeof rawSearch.model === 'string' ? rawSearch.model : undefined,
    channel_id:
      typeof rawSearch.channel_id === 'string'
        ? rawSearch.channel_id
        : undefined,
  }
  const navigate = useNavigate()
  const rootNavigate = navigate
  const queryClient = useQueryClient()
  const activeWindow = normalizeWindow(search.window)
  const [refreshMs, setRefreshMs] = useState<number | false>(30_000)
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards')
  const [familyFilter, setFamilyFilter] = useState<'ALL' | ModelFamilyKey>(
    'ALL'
  )
  const [accountFilter, setAccountFilter] = useState('ALL')
  const [channelFilter, setChannelFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [sampleFilter, setSampleFilter] = useState<'ALL' | 'SAMPLED' | 'EMPTY'>(
    'ALL'
  )
  const [showDisabled, setShowDisabled] = useState(true)
  const [keyword, setKeyword] = useState('')
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(
    search.channel_id ?? null
  )
  const [overrideTarget, setOverrideTarget] =
    useState<ChannelHealthSummaryItem | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const summaryQuery = useQuery({
    queryKey: ['channel-health-summary', activeWindow, search.model],
    queryFn: () =>
      parityApi.getChannelHealthSummary({
        window: activeWindow,
        ...(search.model ? { model: search.model } : {}),
      }),
    refetchInterval: refreshMs,
  })

  useEffect(() => {
    if (refreshMs === false || summaryQuery.dataUpdatedAt <= 0) return
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 1_000)
    return () => window.clearInterval(timer)
  }, [refreshMs, summaryQuery.dataUpdatedAt])

  const lastRefreshedAt = summaryQuery.dataUpdatedAt
  const latestNodeUpdatedAt = useMemo(() => {
    const nodes = summaryQuery.data?.nodes ?? []
    return nodes.reduce(
      (max, node) => Math.max(max, node.updated_at_ms ?? 0),
      0
    )
  }, [summaryQuery.data?.nodes])
  const countdownSec = computeRefreshCountdownSec(
    lastRefreshedAt,
    refreshMs,
    nowMs
  )
  const refreshButtonLabel = summaryQuery.isFetching
    ? '刷新中…'
    : countdownSec !== null
      ? `刷新 ${countdownSec}s`
      : '立即刷新'
  const headerDescription =
    lastRefreshedAt > 0
      ? latestNodeUpdatedAt > 0
        ? `上次刷新 ${formatRefreshTimestamp(lastRefreshedAt)} · 节点上报截至 ${formatRefreshTimestamp(latestNodeUpdatedAt)}`
        : `上次刷新 ${formatRefreshTimestamp(lastRefreshedAt)}`
      : '实时路由完成率、时间片红绿状态条、多轨冷却、首字延迟与自动切流监控。'

  const eventsQuery = useQuery({
    queryKey: ['channel-health-events', 'recent'],
    queryFn: () => parityApi.getChannelHealthEvents({ limit: 20 }),
    refetchInterval: refreshMs,
  })

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['channel-health-summary'] })
    void queryClient.invalidateQueries({ queryKey: ['channel-health'] })
    void queryClient.invalidateQueries({ queryKey: ['channel-health-events'] })
    void queryClient.invalidateQueries({ queryKey: ['gateway-health'] })
  }

  const probeMutation = useMutation({
    mutationFn: ({
      channel,
      quarantine,
    }: {
      channel: ChannelHealthSummaryItem
      quarantine?: RouteQuarantine
    }) =>
      parityApi.testChannel(channel.channel_id, {
        mode: 'live',
        ...(quarantine
          ? {
              probe_mode: 'chat_minimal',
              route_id: quarantine.route_id,
              incident_id: quarantine.incident_id,
              operation: quarantine.operation,
              recover_on_success: true,
            }
          : { probe_mode: 'models' }),
      }),
    onSuccess: ({ data: res }, { channel }) => {
      if (res.probe?.recovered) {
        toast.success(`${channel.channel_name} 探测成功，已进入慢启动恢复`)
      } else if (res.ok) {
        toast.success(
          `${channel.channel_name} 探测完成（HTTP ${res.probe?.http_status ?? 'OK'}）`
        )
      } else {
        toast.warning(
          `${channel.channel_name} 探测未通过：${res.probe?.error ?? (res.probe?.http_status ? `HTTP ${res.probe.http_status}` : '上游异常')}`
        )
      }
      invalidateAll()
    },
    onError: (error) => {
      toast.error(describeError(error).message)
    },
  })

  const resetMutation = useMutation({
    mutationFn: (channel: ChannelHealthSummaryItem) =>
      parityApi.resetChannelCircuit(channel.channel_id, {
        reason: 'manual admin health panel reset',
      }),
    onSuccess: (_, channel) => {
      toast.success(`${channel.channel_name} 软故障已重置`)
      invalidateAll()
    },
    onError: (error) => {
      toast.error(describeError(error).message)
    },
  })

  const selectedChannel = useMemo(
    () =>
      summaryQuery.data?.channels.find(
        (item) => item.channel_id === selectedChannelId
      ) ?? null,
    [summaryQuery.data, selectedChannelId]
  )

  const channelNameById = useMemo(
    () =>
      new Map(
        (summaryQuery.data?.channels ?? []).map((item) => [
          item.channel_id,
          item.channel_name,
        ])
      ),
    [summaryQuery.data]
  )

  const columns: ColumnDef<ChannelHealthSummaryItem>[] = [
    {
      accessorKey: 'channel_name',
      header: '渠道',
      cell: ({ row }) => (
        <div className='space-y-0.5'>
          <Button
            variant='link'
            className='h-auto p-0 font-medium'
            onClick={() => setSelectedChannelId(row.original.channel_id)}
          >
            {row.original.channel_name}
          </Button>
          <div className='text-xs text-muted-foreground'>
            {row.original.adapter_name}
          </div>
        </div>
      ),
    },
    {
      accessorKey: 'effective_status',
      header: '实时状态',
      cell: ({ row }) => {
        const subtitle = describeChannelRuntimeState(row.original)
        return (
          <div className='space-y-1'>
            <StatusBadge
              domain='channelHealth'
              value={row.original.effective_status}
            />
            {subtitle && (
              <div className='text-xs text-muted-foreground'>{subtitle}</div>
            )}
          </div>
        )
      },
    },
    {
      id: 'complete_rate',
      header: '完成率',
      cell: ({ row }) => (
        <div className='space-y-0.5 font-mono text-xs'>
          <div className='text-sm font-medium text-foreground'>
            {formatPercent(row.original.complete_rate)}
          </div>
          <div className='text-muted-foreground'>
            60s: {formatPercent(row.original.complete_rate_60s)}
          </div>
        </div>
      ),
    },
    {
      id: 'errors',
      header: '429 / 渠道错误率',
      cell: ({ row }) => (
        <div className='space-y-0.5 font-mono text-xs'>
          <div>
            {formatPercent(row.original.rate_limit_rate)} /{' '}
            {formatPercent(row.original.error_rate)}
          </div>
          <div className='text-muted-foreground'>
            尝试 {row.original.attempts_total} · 失败{' '}
            {row.original.channel_failures_total}
          </div>
        </div>
      ),
    },
    {
      id: 'concurrency',
      header: '实时并发',
      cell: ({ row }) => (
        <div className='space-y-0.5 font-mono text-xs'>
          <div>{row.original.in_flight ?? 0} 在途</div>
          <div className='text-muted-foreground'>
            占用 {formatPercent(row.original.concurrency_utilization ?? 0)}
          </div>
        </div>
      ),
    },
    {
      id: 'ttft',
      header: 'P50 / P95 首字',
      cell: ({ row }) => (
        <div className='space-y-0.5 font-mono text-xs'>
          <div>
            {formatLatencyMs(row.original.p50_ttft_ms)} /{' '}
            {formatLatencyMs(row.original.p95_ttft_ms)}
          </div>
          <div className='text-muted-foreground'>
            实时 P99 {formatLatencyMs(row.original.latency_p99_ms)}
          </div>
        </div>
      ),
    },
    {
      id: 'speed_cache',
      header: '速率 / KV 缓存',
      cell: ({ row }) => (
        <div className='space-y-0.5 font-mono text-xs'>
          <div>
            {formatTps(
              row.original.avg_tps ?? row.original.ewma_tokens_per_sec
            )}
          </div>
          <div className='text-muted-foreground'>
            P90 {formatTps(row.original.tps_p90)} · 缓存{' '}
            {formatPercent(row.original.cache_hit_rate)}
          </div>
        </div>
      ),
    },
    {
      id: 'failover',
      header: '自动切流 / 补贴',
      cell: ({ row }) => (
        <div className='space-y-0.5 font-mono text-xs'>
          <div>
            切出 {row.original.failover_out_total} / 切入{' '}
            {row.original.failover_in_success_total}
          </div>
          <div className='text-muted-foreground'>
            缓存重试 {row.original.in_place_cache_retries} · 补贴{' '}
            {formatSubsidyLossByCurrency(row.original.subsidy_loss_by_currency)}
          </div>
        </div>
      ),
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <RowActions
          actions={[
            {
              label: '查看趋势与事件',
              onSelect: () => setSelectedChannelId(row.original.channel_id),
            },
            {
              label: '检查连通性',
              onSelect: () => probeMutation.mutate({ channel: row.original }),
            },
            {
              label: '人工排空 / 降权',
              onSelect: () => setOverrideTarget(row.original),
            },
            {
              label: '重置软故障',
              onSelect: () => resetMutation.mutate(row.original),
            },
            {
              label: '查看渠道失败尝试',
              onSelect: () =>
                void rootNavigate({
                  to: '/ops/requests',
                  search: {
                    failed_channel_id: row.original.channel_id,
                  } as never,
                }),
            },
          ]}
        />
      ),
    },
  ]

  const eventColumns: ColumnDef<ChannelHealthEvent>[] = [
    {
      accessorKey: 'occurred_at',
      header: '发生时间',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {formatDateTime(row.original.occurred_at, true)}
        </span>
      ),
    },
    {
      accessorKey: 'severity',
      header: '级别',
      cell: ({ row }) => (
        <StatusBadge
          domain='healthEventSeverity'
          value={row.original.severity}
        />
      ),
    },
    {
      accessorKey: 'event_type',
      header: '事件类型',
      cell: ({ row }) => (
        <span className='text-xs font-medium'>
          {healthEventTypeLabel(row.original.event_type)}
        </span>
      ),
    },
    {
      accessorKey: 'channel_id',
      header: '渠道',
      cell: ({ row }) => {
        const chId = row.original.channel_id
        if (!chId)
          return <span className='text-xs text-muted-foreground'>—</span>
        return (
          <Button
            variant='link'
            className='h-auto p-0 text-xs'
            onClick={() => setSelectedChannelId(chId)}
          >
            {channelNameById.get(chId) ?? chId}
          </Button>
        )
      },
    },
    {
      accessorKey: 'node_id',
      header: '节点',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>{row.original.node_id}</span>
      ),
    },
    {
      accessorKey: 'reason',
      header: '原因',
      cell: ({ row }) => (
        <span className='text-xs text-muted-foreground'>
          {row.original.reason ?? '—'}
        </span>
      ),
    },
  ]

  return (
    <PageLayout
      title='渠道 SLA'
      description={headerDescription}
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          <div
            className='inline-flex items-center rounded-md bg-muted p-0.5'
            role='group'
            aria-label='自动刷新频率'
          >
            {refreshOptions.map((opt) => (
              <button
                key={String(opt.value)}
                type='button'
                onClick={() => {
                  setRefreshMs(opt.value)
                  setNowMs(Date.now())
                }}
                className={
                  refreshMs === opt.value
                    ? 'rounded bg-background px-2 py-1 text-xs font-medium text-foreground shadow-2xs'
                    : 'rounded px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground'
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
          <Button
            variant='outline'
            size='sm'
            className='h-7 min-w-[78px] px-2.5 font-mono text-xs tabular-nums'
            disabled={summaryQuery.isFetching}
            onClick={() => {
              setNowMs(Date.now())
              void summaryQuery.refetch()
              void eventsQuery.refetch()
            }}
          >
            {refreshButtonLabel}
          </Button>
        </div>
      }
    >
      <QueryContent query={summaryQuery}>
        {(data) => {
          const allRoutes =
            data.routes && data.routes.length > 0
              ? data.routes
              : buildFallbackRoutesFromChannels(data.channels)

          const familyCounts: Record<ModelFamilyKey, number> = {
            Claude: 0,
            GPT: 0,
            Gemini: 0,
            Other: 0,
          }
          for (const item of allRoutes) {
            familyCounts[inferModelFamily(item.model, item.adapter_name)] += 1
          }

          const accountOptions = Array.from(
            new Map(
              allRoutes.map((r) => [r.account_id, r.account_name])
            ).entries()
          )
          const channelOptions = data.channels.map((ch) => ({
            id: ch.channel_id,
            name: ch.channel_name,
          }))
          const modelOptions = Array.from(
            new Set(allRoutes.map((r) => r.model))
          ).sort()

          const normalizedKeyword = keyword.trim().toLowerCase()
          const filteredRoutes = allRoutes.filter((item) => {
            if (!showDisabled && !item.enabled) return false
            if (
              familyFilter !== 'ALL' &&
              inferModelFamily(item.model, item.adapter_name) !== familyFilter
            ) {
              return false
            }
            if (accountFilter !== 'ALL' && item.account_id !== accountFilter) {
              return false
            }
            if (channelFilter !== 'ALL' && item.channel_id !== channelFilter) {
              return false
            }
            if (
              statusFilter !== 'ALL' &&
              item.effective_status !== statusFilter
            ) {
              return false
            }
            if (sampleFilter === 'SAMPLED' && item.attempts_total === 0) {
              return false
            }
            if (sampleFilter === 'EMPTY' && item.attempts_total > 0) {
              return false
            }
            if (
              normalizedKeyword &&
              !`${item.model} ${item.channel_name} ${item.account_name}`
                .toLowerCase()
                .includes(normalizedKeyword)
            ) {
              return false
            }
            return true
          })

          const filteredChannels = data.channels.filter((ch) => {
            if (!showDisabled && ch.channel_state !== 'ACTIVE') return false
            if (accountFilter !== 'ALL' && ch.account_id !== accountFilter) {
              return false
            }
            if (channelFilter !== 'ALL' && ch.channel_id !== channelFilter) {
              return false
            }
            if (
              statusFilter !== 'ALL' &&
              ch.effective_status !== statusFilter
            ) {
              return false
            }
            if (sampleFilter === 'SAMPLED' && ch.attempts_total === 0) {
              return false
            }
            if (sampleFilter === 'EMPTY' && ch.attempts_total > 0) {
              return false
            }
            if (
              normalizedKeyword &&
              !`${ch.channel_name} ${ch.adapter_name ?? ''}`
                .toLowerCase()
                .includes(normalizedKeyword)
            ) {
              return false
            }
            return true
          })

          const sampledCount = allRoutes.filter(
            (r) => r.attempts_total > 0
          ).length
          const activeWindowLabel =
            windows.find((w) => w.value === activeWindow)?.label ?? '近 1 小时'

          return (
            <div className='space-y-3'>
              <div className='flex flex-wrap items-center justify-between gap-2 text-xs'>
                <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground'>
                  <span>
                    <strong className='font-semibold text-foreground'>
                      {data.total_channels}
                    </strong>{' '}
                    渠道
                  </span>
                  <span>
                    <strong className='font-semibold text-foreground'>
                      {allRoutes.length}
                    </strong>{' '}
                    条路由
                  </span>
                  <span>
                    <strong className='font-semibold text-foreground'>
                      {sampledCount}
                    </strong>{' '}
                    条有样本
                  </span>
                  <span>
                    完成率{' '}
                    <strong className='font-mono font-semibold text-foreground'>
                      {formatPercent(data.overall.complete_rate)}
                    </strong>
                  </span>
                  <span>
                    健康{' '}
                    <strong className='text-emerald-600 dark:text-emerald-400'>
                      {data.summary_counts.healthy}
                    </strong>
                    {' · '}降级{' '}
                    <strong className='text-amber-600 dark:text-amber-400'>
                      {data.summary_counts.degraded +
                        data.summary_counts.slow_start +
                        data.summary_counts.cooldown}
                    </strong>
                    {' · '}熔断{' '}
                    <strong className='text-rose-600 dark:text-rose-400'>
                      {data.summary_counts.open}
                    </strong>
                    {' · '}排空/降权{' '}
                    <strong className='text-foreground'>
                      {data.summary_counts.drained +
                        data.summary_counts.deweighted}
                    </strong>
                  </span>
                  <span className='font-mono'>
                    切出 {data.overall.failover_out_total} · 毛利拦截{' '}
                    {data.overall.margin_guard_blocked} · 补贴亏损{' '}
                    {formatSubsidyLossByCurrency(
                      data.overall.subsidy_loss_by_currency
                    )}
                  </span>
                </div>

                <div
                  className='flex flex-wrap items-center gap-1.5'
                  role='group'
                  aria-label='模型家族筛选'
                >
                  <button
                    type='button'
                    onClick={() => setFamilyFilter('ALL')}
                    className={cn(
                      'rounded-md px-2 py-1 text-xs font-medium transition-colors',
                      familyFilter === 'ALL'
                        ? 'bg-foreground text-background'
                        : 'bg-muted text-muted-foreground hover:text-foreground'
                    )}
                  >
                    全部 {allRoutes.length}
                  </button>
                  {familyOrder
                    .filter((key) => familyCounts[key] > 0)
                    .map((key) => (
                      <button
                        key={key}
                        type='button'
                        onClick={() =>
                          setFamilyFilter((prev) =>
                            prev === key ? 'ALL' : key
                          )
                        }
                        className={cn(
                          'rounded-md px-2 py-1 text-xs font-medium transition-colors',
                          familyFilter === key
                            ? 'bg-foreground text-background'
                            : familyPillTone[key]
                        )}
                      >
                        {familyLabel[key]} {familyCounts[key]}
                      </button>
                    ))}
                </div>
              </div>

              <div className='grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-7'>
                <div className='space-y-1'>
                  <label className='block text-[11px] text-muted-foreground'>
                    上游账户
                  </label>
                  <Select
                    value={accountFilter}
                    onValueChange={setAccountFilter}
                  >
                    <SelectTrigger
                      size='sm'
                      className='h-8 w-full text-xs'
                      aria-label='上游账户筛选'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='ALL'>全部上游</SelectItem>
                      {accountOptions.map(([id, name]) => (
                        <SelectItem key={id} value={id}>
                          {name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className='space-y-1'>
                  <label className='block text-[11px] text-muted-foreground'>
                    渠道
                  </label>
                  <Select
                    value={channelFilter}
                    onValueChange={setChannelFilter}
                  >
                    <SelectTrigger
                      size='sm'
                      className='h-8 w-full text-xs'
                      aria-label='渠道筛选'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='ALL'>全部渠道</SelectItem>
                      {channelOptions.map((ch) => (
                        <SelectItem key={ch.id} value={ch.id}>
                          {ch.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className='space-y-1'>
                  <label className='block text-[11px] text-muted-foreground'>
                    模型
                  </label>
                  <Select
                    value={search.model ?? 'ALL'}
                    onValueChange={(next) =>
                      void navigate({
                        to: '.',
                        search: ((prev: Record<string, unknown>) => ({
                          ...prev,
                          model: next === 'ALL' ? undefined : next,
                        })) as never,
                      })
                    }
                  >
                    <SelectTrigger
                      size='sm'
                      className='h-8 w-full text-xs'
                      aria-label='按模型筛选'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='ALL'>全部模型</SelectItem>
                      {modelOptions.map((m) => (
                        <SelectItem key={m} value={m}>
                          {m}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className='space-y-1'>
                  <label className='block text-[11px] text-muted-foreground'>
                    实时状态
                  </label>
                  <Select value={statusFilter} onValueChange={setStatusFilter}>
                    <SelectTrigger
                      size='sm'
                      className='h-8 w-full text-xs'
                      aria-label='实时状态筛选'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='ALL'>全部状态</SelectItem>
                      <SelectItem value='HEALTHY'>健康</SelectItem>
                      <SelectItem value='DEGRADED'>降级</SelectItem>
                      <SelectItem value='OPEN'>已熔断</SelectItem>
                      <SelectItem value='COOLDOWN'>冷却中</SelectItem>
                      <SelectItem value='SLOW_START'>慢启动恢复</SelectItem>
                      <SelectItem value='DRAINED'>人工排空</SelectItem>
                      <SelectItem value='DEWEIGHTED'>人工降权</SelectItem>
                      <SelectItem value='DISABLED'>已停用</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className='space-y-1'>
                  <label className='block text-[11px] text-muted-foreground'>
                    样本
                  </label>
                  <Select
                    value={sampleFilter}
                    onValueChange={(value) =>
                      setSampleFilter(value as 'ALL' | 'SAMPLED' | 'EMPTY')
                    }
                  >
                    <SelectTrigger
                      size='sm'
                      className='h-8 w-full text-xs'
                      aria-label='样本状态筛选'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='ALL'>全部样本状态</SelectItem>
                      <SelectItem value='SAMPLED'>仅有样本</SelectItem>
                      <SelectItem value='EMPTY'>仅无样本</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className='space-y-1'>
                  <label className='block text-[11px] text-muted-foreground'>
                    统计窗口
                  </label>
                  <Select
                    value={activeWindow}
                    onValueChange={(value) =>
                      void navigate({
                        to: '.',
                        search: ((prev: Record<string, unknown>) => ({
                          ...prev,
                          window: value as ChannelHealthWindow,
                        })) as never,
                      })
                    }
                  >
                    <SelectTrigger
                      size='sm'
                      className='h-8 w-full text-xs'
                      aria-label='统计窗口'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {windows.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className='space-y-1'>
                  <label className='block text-[11px] text-muted-foreground'>
                    搜索
                  </label>
                  <Input
                    aria-label='搜索渠道或模型'
                    placeholder='渠道、模型或上游'
                    className='h-8 text-xs'
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                  />
                </div>
              </div>

              <div className='flex flex-wrap items-center justify-between gap-2 border-y py-1.5 text-xs text-muted-foreground'>
                <div>
                  显示{' '}
                  <span className='font-mono font-medium text-foreground'>
                    {viewMode === 'cards'
                      ? `${filteredRoutes.length} / ${allRoutes.length}`
                      : `${filteredChannels.length} / ${data.channels.length}`}
                  </span>{' '}
                  {viewMode === 'cards' ? '条路由' : '个渠道'} ·{' '}
                  {activeWindowLabel}
                </div>

                <div className='flex flex-wrap items-center gap-3 text-[11px]'>
                  <span className='font-mono font-semibold text-foreground'>
                    {activeWindow}
                  </span>
                  <span className='inline-flex items-center gap-1'>
                    <span className='size-2 rounded-[2px] bg-emerald-500' />
                    成功
                  </span>
                  <span className='inline-flex items-center gap-1'>
                    <span className='size-2 rounded-[2px] bg-rose-500' />
                    失败
                  </span>
                  <span className='inline-flex items-center gap-1'>
                    <span className='size-2 rounded-[2px] bg-amber-400' />
                    限流(429)
                  </span>
                  <span className='inline-flex items-center gap-1'>
                    <span className='size-2 rounded-[2px] bg-slate-200 dark:bg-slate-700' />
                    无流量
                  </span>
                  <span className='hidden border-l pl-2.5 text-muted-foreground md:inline'>
                    下沿：时间片实时轨
                  </span>
                </div>

                <div className='flex items-center gap-3'>
                  <label className='inline-flex cursor-pointer items-center gap-1.5 text-xs text-foreground'>
                    <input
                      type='checkbox'
                      className='size-3.5 rounded accent-foreground'
                      checked={showDisabled}
                      onChange={(e) => setShowDisabled(e.target.checked)}
                    />
                    显示停用
                  </label>

                  <div
                    className='inline-flex items-center rounded-md border bg-muted/60 p-0.5'
                    role='group'
                    aria-label='视图切换'
                  >
                    <button
                      type='button'
                      aria-pressed={viewMode === 'cards'}
                      onClick={() => setViewMode('cards')}
                      className={cn(
                        'rounded px-2.5 py-0.5 text-xs font-medium transition-colors',
                        viewMode === 'cards'
                          ? 'bg-foreground text-background'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      卡片
                    </button>
                    <button
                      type='button'
                      aria-pressed={viewMode === 'table'}
                      onClick={() => setViewMode('table')}
                      className={cn(
                        'rounded px-2.5 py-0.5 text-xs font-medium transition-colors',
                        viewMode === 'table'
                          ? 'bg-foreground text-background'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      表格
                    </button>
                  </div>
                </div>
              </div>

              {viewMode === 'cards' ? (
                <ChannelSlaCardGrid
                  routes={filteredRoutes}
                  window={activeWindow}
                  onSelectChannel={(id) => setSelectedChannelId(id)}
                />
              ) : (
                <SectionCard
                  title='渠道实时健康矩阵'
                  description='点击渠道名称查看分钟级/小时级趋势、12 类异常分布、事件时间线及多节点视图。'
                >
                  <DataGrid
                    rows={filteredChannels}
                    columns={columns}
                    getRowId={(item) => item.channel_id}
                    emptyText='暂无已配置的渠道'
                  />
                </SectionCard>
              )}
            </div>
          )
        }}
      </QueryContent>

      <SectionCard
        title='近期健康与切流事件'
        description='记录熔断开启、多轨冷却、主动探测恢复、人工覆盖与补贴预算告警。'
      >
        <QueryContent query={eventsQuery}>
          {({ items }) => (
            <DataGrid
              rows={items}
              columns={eventColumns}
              getRowId={(ev) => ev.id}
              emptyText='暂无健康事件记录'
            />
          )}
        </QueryContent>
      </SectionCard>

      <ChannelHealthDrawer
        channel={selectedChannel}
        window={activeWindow}
        model={search.model}
        nodes={summaryQuery.data?.nodes ?? []}
        probePending={probeMutation.isPending}
        resetPending={resetMutation.isPending}
        onProbe={(channel, quarantine) =>
          probeMutation.mutate({ channel, quarantine })
        }
        onReset={(item) => resetMutation.mutate(item)}
        onOpenOverride={(item) => setOverrideTarget(item)}
        onClose={() => setSelectedChannelId(null)}
      />

      {overrideTarget && (
        <RuntimeOverrideDialog
          channelId={overrideTarget.channel_id}
          channelName={overrideTarget.channel_name}
          currentOverride={overrideTarget.runtime_override}
          onClose={() => setOverrideTarget(null)}
        />
      )}
    </PageLayout>
  )
}
