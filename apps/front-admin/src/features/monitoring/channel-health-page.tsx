import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi } from '@/api'
import { toast } from 'sonner'
import {
  type ChannelHealthEvent,
  type ChannelHealthSummaryItem,
  type ChannelHealthWindow,
} from '@/api/parity'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { StatCard } from '@/components/display/stat-card'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, RowActions } from '@/components/resource-table'
import { ChannelHealthDrawer } from './channel-health-drawer'
import {
  describeChannelRuntimeState,
  formatLatencyMs,
  formatPercent,
  formatTps,
  healthEventTypeLabel,
} from './channel-health-format'
import { RuntimeOverrideDialog } from './runtime-override-dialog'

const route = getRouteApi('/_authenticated/channel-health')

const windows: { value: ChannelHealthWindow; label: string }[] = [
  { value: '15m', label: '15 分钟' },
  { value: '1h', label: '1 小时' },
  { value: '6h', label: '6 小时' },
  { value: '24h', label: '24 小时' },
  { value: '7d', label: '7 天' },
]

const refreshOptions: { value: number | false; label: string }[] = [
  { value: 10_000, label: '10 秒自动刷新' },
  { value: 30_000, label: '30 秒自动刷新' },
  { value: false, label: '手动刷新' },
]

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
  const search = route.useSearch()
  const navigate = route.useNavigate()
  const rootNavigate = useNavigate()
  const queryClient = useQueryClient()
  const activeWindow = normalizeWindow(search.window)
  const [refreshMs, setRefreshMs] = useState<number | false>(30_000)
  const [modelDraft, setModelDraft] = useState(search.model ?? '')
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(
    search.channel_id ?? null
  )
  const [overrideTarget, setOverrideTarget] =
    useState<ChannelHealthSummaryItem | null>(null)

  const summaryQuery = useQuery({
    queryKey: ['channel-health-summary', activeWindow, search.model],
    queryFn: () =>
      parityApi.getChannelHealthSummary({
        window: activeWindow,
        ...(search.model ? { model: search.model } : {}),
      }),
    refetchInterval: refreshMs,
  })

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
    mutationFn: (channel: ChannelHealthSummaryItem) =>
      parityApi.testChannel(channel.channel_id, {
        mode: 'live',
        recover_on_success: true,
      }),
    onSuccess: ({ data: res }, channel) => {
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
      toast.success(`${channel.channel_name} 熔断与冷却状态已重置`)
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
            {row.original.kind}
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
      id: 'ttft',
      header: 'P50 / P95 首字',
      cell: ({ row }) => (
        <div className='font-mono text-xs'>
          {formatLatencyMs(row.original.p50_ttft_ms)} /{' '}
          {formatLatencyMs(row.original.p95_ttft_ms)}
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
            缓存 {formatPercent(row.original.cache_hit_rate)}
          </div>
        </div>
      ),
    },
    {
      id: 'failover',
      header: '自动切流',
      cell: ({ row }) => (
        <div className='space-y-0.5 font-mono text-xs'>
          <div>
            切出 {row.original.failover_out_total} / 切入{' '}
            {row.original.failover_in_success_total}
          </div>
          <div className='text-muted-foreground'>
            缓存重试 {row.original.in_place_cache_retries}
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
              label: '立即探测并恢复',
              onSelect: () => probeMutation.mutate(row.original),
            },
            {
              label: '人工排空 / 降权',
              onSelect: () => setOverrideTarget(row.original),
            },
            {
              label: '重置熔断与冷却',
              onSelect: () => resetMutation.mutate(row.original),
            },
            {
              label: '查看渠道失败尝试',
              onSelect: () =>
                void rootNavigate({
                  to: '/request-logs',
                  search: {
                    failed_channel_id: row.original.channel_id,
                  },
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
      cell: ({ row }) => healthEventTypeLabel(row.original.event_type),
    },
    {
      accessorKey: 'channel_id',
      header: '渠道',
      cell: ({ row }) => {
        const id = row.original.channel_id
        if (!id) return '—'
        const name = channelNameById.get(id) ?? id
        return (
          <Button
            variant='link'
            className='h-auto p-0 text-xs'
            onClick={() => setSelectedChannelId(id)}
          >
            {name}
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
      title='渠道健康监控'
      description='统一观测各上游渠道的实时熔断、多轨冷却、慢启动恢复、首字延迟、KV 缓存命中率与自动切流效果。'
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          <div
            className='inline-flex items-center rounded-lg bg-muted p-0.5'
            role='group'
            aria-label='自动刷新频率'
          >
            {refreshOptions.map((opt) => (
              <button
                key={String(opt.value)}
                type='button'
                onClick={() => setRefreshMs(opt.value)}
                className={
                  refreshMs === opt.value
                    ? 'rounded-md bg-background px-2.5 py-1 text-xs font-medium text-foreground shadow-xs'
                    : 'rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground'
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
          <Button
            variant='outline'
            size='sm'
            disabled={summaryQuery.isFetching}
            onClick={() => {
              void summaryQuery.refetch()
              void eventsQuery.refetch()
            }}
          >
            立即刷新
          </Button>
        </div>
      }
    >
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div
          className='flex flex-wrap gap-2'
          role='group'
          aria-label='时间窗口'
        >
          {windows.map((opt) => (
            <Button
              key={opt.value}
              size='sm'
              variant={activeWindow === opt.value ? 'secondary' : 'outline'}
              aria-pressed={activeWindow === opt.value}
              onClick={() =>
                void navigate({
                  search: (previous) => ({ ...previous, window: opt.value }),
                })
              }
            >
              {opt.label}
            </Button>
          ))}
        </div>
        <form
          className='flex items-center gap-2'
          onSubmit={(event) => {
            event.preventDefault()
            void navigate({
              search: (previous) => ({
                ...previous,
                model: modelDraft.trim() || undefined,
              }),
            })
          }}
        >
          <Input
            aria-label='按模型筛选'
            placeholder='按模型名筛选（选填）'
            className='h-8 w-52 text-xs'
            value={modelDraft}
            onChange={(event) => setModelDraft(event.target.value)}
          />
          <Button type='submit' size='sm' variant='outline'>
            筛选
          </Button>
          {search.model && (
            <Button
              type='button'
              size='sm'
              variant='ghost'
              onClick={() => {
                setModelDraft('')
                void navigate({
                  search: (previous) => ({ ...previous, model: undefined }),
                })
              }}
            >
              清除
            </Button>
          )}
        </form>
      </div>

      <QueryContent query={summaryQuery}>
        {(data) => (
          <>
            <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-5'>
              <StatCard
                label='健康渠道'
                value={data.summary_counts.healthy}
                hint={`共 ${data.total_channels} 个已配置渠道`}
              />
              <StatCard
                label='降级 / 慢启动'
                value={
                  data.summary_counts.degraded + data.summary_counts.slow_start
                }
                hint={`降级 ${data.summary_counts.degraded} · 慢启动 ${data.summary_counts.slow_start}`}
              />
              <StatCard
                label='熔断 / 冷却中'
                value={data.summary_counts.open + data.summary_counts.cooldown}
                hint={`熔断 ${data.summary_counts.open} · 冷却 ${data.summary_counts.cooldown}`}
              />
              <StatCard
                label='人工排空 / 降权'
                value={
                  data.summary_counts.drained + data.summary_counts.deweighted
                }
                hint={`已停用 ${data.summary_counts.disabled} · 集群节点 ${Math.max(1, data.nodes.length)}`}
              />
              <StatCard
                label='窗口总完成率'
                value={formatPercent(data.overall.complete_rate)}
                hint={`切出 ${data.overall.failover_out_total} · 切入 ${data.overall.failover_in_success_total} · 毛利拦截 ${data.overall.margin_guard_blocked}`}
              />
            </div>

            <SectionCard
              title='渠道实时健康矩阵'
              description='点击渠道名称查看分钟级/小时级趋势、10 类异常分布、事件时间线及多节点视图。'
            >
              <DataGrid
                rows={data.channels}
                columns={columns}
                getRowId={(item) => item.channel_id}
                emptyText='暂无已配置的渠道'
              />
            </SectionCard>
          </>
        )}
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
        onProbe={(item) => probeMutation.mutate(item)}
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
