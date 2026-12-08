import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi, upstreamApi } from '@/api'
import { HeartPulse, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminChannelTestResult } from '@/api/parity'
import { type Channel, type ChannelHealth } from '@/api/upstream'
import { describeError } from '@/lib/api-error'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { ErrorAlert } from '@/components/display/error-alert'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { SyncBadge } from '@/components/display/sync-badge'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import {
  cooldownTrackLabel,
  formatConcurrencyLoad,
  formatDurationMs,
  formatLatencyMs,
  formatTps,
} from '@/features/monitoring/channel-health-format'
import { RuntimeOverrideDialog } from '@/features/monitoring/runtime-override-dialog'
import { UpstreamAccountFilter } from '@/features/shared/entity-filter'
import { UpstreamAccountName } from '@/features/shared/entity-name'
import { ChannelDialog } from './channel-dialog'

const filters: FilterField[] = [
  { key: 'search', label: '关键词' },
  {
    key: 'account_id',
    label: '归属上游',
    control: UpstreamAccountFilter,
  },
  {
    key: 'enabled',
    label: '启用状态',
    options: [
      { value: 'true', label: '启用' },
      { value: 'false', label: '停用' },
    ],
  },
]

type ChannelDetailsProps = { channel: Channel; health?: ChannelHealth }

function ChannelDetails({ channel, health }: ChannelDetailsProps) {
  return (
    <>
      <DetailList
        items={[
          { label: '渠道 ID', value: <CopyableText value={channel.id} /> },
          {
            label: '上游账户',
            value: <UpstreamAccountName id={channel.accountId} />,
          },
          {
            label: '供应商插件 ID',
            value: <CopyableText value={channel.providerPluginId} />,
          },
          { label: '插件绑定版本', value: channel.providerBindingRevision },
          { label: '连续失败次数', value: health?.consecutive_failures },
          {
            label: '实时并发负载',
            value: formatConcurrencyLoad(
              health?.in_flight,
              health?.concurrency_utilization
            ),
          },
          {
            label: '平均延迟（EWMA）',
            value:
              health?.ewma_latency_ms == null
                ? '—'
                : `${Math.round(health.ewma_latency_ms)} ms`,
          },
          {
            label: '实时延迟（P50 / P95 / P99）',
            value: `${formatLatencyMs(health?.latency_p50_ms)} / ${formatLatencyMs(health?.latency_p95_ms)} / ${formatLatencyMs(health?.latency_p99_ms)}`,
          },
          {
            label: '输出速率（EWMA）',
            value: formatTps(health?.ewma_tokens_per_sec),
          },
          {
            label: '实时吞吐下界（P50 / P90）',
            value: `${formatTps(health?.tps_p50)} / ${formatTps(health?.tps_p90)}`,
          },
          {
            label: '冷却状态',
            value:
              health && (health.cooldown_remaining_ms ?? 0) > 0
                ? `${cooldownTrackLabel(health.cooldown_reason)}（剩余 ${formatDurationMs(health.cooldown_remaining_ms)}）`
                : '无',
          },
          {
            label: '人工运行时覆盖',
            value:
              health?.runtime_override &&
              health.runtime_override.mode !== 'NORMAL'
                ? `${health.runtime_override.mode === 'DRAINED' ? '已排空' : `降权 ×${health.runtime_override.weight_factor}`}${health.runtime_override.reason ? ` · ${health.runtime_override.reason}` : ''}`
                : '正常',
          },
          { label: '熔断退避级别', value: health?.backoff_level },
          {
            label: '正在探测',
            value: health ? (health.probe_in_flight ? '是' : '否') : '—',
          },
        ]}
      />
      <div className='space-y-2'>
        <h3 className='font-medium'>路由策略</h3>
        <JsonView value={channel.routingPolicy} />
      </div>
      <div className='space-y-2'>
        <h3 className='font-medium'>适配器配置</h3>
        <JsonView value={channel.adapterConfig} />
      </div>
    </>
  )
}

export function ChannelsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Channel | null>(null)
  const [detail, setDetail] = useState<Channel | null>(null)
  const [overriding, setOverriding] = useState<Channel | null>(null)
  const [testing, setTesting] = useState<Channel | null>(null)
  const [probeModel, setProbeModel] = useState('')
  const [testResult, setTestResult] = useState<AdminChannelTestResult | null>(
    null
  )
  const [testError, setTestError] = useState<string | null>(null)
  const testMutation = useMutation({
    mutationFn: ({
      channelId,
      upstreamModel,
    }: {
      channelId: string
      upstreamModel?: string
    }) =>
      parityApi.testChannel(channelId, {
        mode: 'live',
        ...(upstreamModel?.trim()
          ? { upstream_model: upstreamModel.trim() }
          : {}),
      }),
    onSuccess: ({ data }) => {
      setTestResult(data)
      setTestError(null)
    },
    onError: (error) => {
      setTestResult(null)
      setTestError(describeError(error).message)
    },
  })
  const resetCircuitMutation = useMutation({
    mutationFn: (channelId: string) =>
      parityApi.resetChannelCircuit(channelId, {
        reason: 'manual admin reset',
      }),
    onSuccess: () => {
      toast.success('熔断器已重置')
      void queryClient.invalidateQueries({ queryKey: ['channel-health'] })
      void queryClient.invalidateQueries({ queryKey: ['gateway-health'] })
    },
    onError: (error) => {
      toast.error(describeError(error).message)
    },
  })
  const runChannelTest = (channel: Channel, upstreamModel?: string) => {
    setTesting(channel)
    setTestResult(null)
    setTestError(null)
    testMutation.mutate({ channelId: channel.id, upstreamModel })
  }
  const healthQuery = useQuery({
    queryKey: ['channel-health'],
    queryFn: upstreamApi.getChannelHealth,
    refetchInterval: 30_000,
  })
  const healthById = useMemo(
    () =>
      new Map(
        healthQuery.data?.channels.map((item) => [item.channel_id, item])
      ),
    [healthQuery.data]
  )
  const probe = testResult?.probe
  const modelListUnavailable =
    probe?.probe_method === 'GET' &&
    probe.reachable &&
    (probe.http_status === 404 || probe.http_status === 405)
  const testTitle = modelListUnavailable
    ? '上游可达'
    : testResult?.ok
      ? '渠道检查通过'
      : '渠道存在异常'

  const columns: ColumnDef<Channel>[] = [
    { accessorKey: 'name', header: '渠道名称' },
    { accessorKey: 'kind', header: '类型' },
    {
      accessorKey: 'accountId',
      header: '上游账户',
      cell: ({ row }) =>
        row.original.account_name ?? (
          <UpstreamAccountName id={row.original.accountId} />
        ),
    },
    {
      accessorKey: 'route_count',
      header: '绑定路由',
      cell: ({ row }) => {
        const count = row.original.route_count
        if (count === undefined) return '—'
        return (
          <Link
            to='/models'
            search={{ tab: 'routes', channel_id: row.original.id } as never}
            className='text-sm text-primary underline-offset-4 hover:underline'
          >
            {count} 条
          </Link>
        )
      },
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='enabled' value={row.original.enabled} />
      ),
    },
    {
      id: 'health',
      header: '熔断与流量状态',
      cell: ({ row }) => {
        const health = healthById.get(row.original.id)
        const overrideMode = health?.runtime_override?.mode
        const badgeValue =
          overrideMode && overrideMode !== 'NORMAL'
            ? overrideMode
            : (health?.cooldown_remaining_ms ?? 0) > 0 &&
                health?.state === 'CLOSED'
              ? 'COOLDOWN'
              : health?.state
        return (
          <div className='space-y-0.5'>
            <StatusBadge domain='channelHealth' value={badgeValue} />
            {health && (health.open_remaining_ms ?? 0) > 0 && (
              <div className='text-xs text-muted-foreground'>
                熔断 {formatDurationMs(health.open_remaining_ms)}
              </div>
            )}
            {health && (health.cooldown_remaining_ms ?? 0) > 0 && (
              <div className='text-xs text-muted-foreground'>
                {cooldownTrackLabel(health.cooldown_reason)}{' '}
                {formatDurationMs(health.cooldown_remaining_ms)}
              </div>
            )}
          </div>
        )
      },
    },
    {
      accessorKey: 'syncStatus',
      header: '同步',
      cell: ({ row }) => (
        <div className='space-y-1'>
          <SyncBadge row={row.original} />
          {row.original.secretSyncPending && (
            <Badge variant='destructive'>需重新填写密钥</Badge>
          )}
        </div>
      ),
    },
    {
      accessorKey: 'baseUrl',
      header: '上游地址',
      cell: ({ row }) => <CopyableText value={row.original.baseUrl} />,
    },
    {
      id: 'limits',
      header: 'RPM / 并发',
      cell: ({ row }) => `${row.original.rpm} / ${row.original.concurrency}`,
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <RowActions
          actions={[
            { label: '查看详情', onSelect: () => setDetail(row.original) },
            {
              label: '测试连接',
              onSelect: () => {
                setProbeModel('')
                runChannelTest(row.original)
              },
            },
            {
              label: '重置熔断器',
              onSelect: () => resetCircuitMutation.mutate(row.original.id),
            },
            {
              label: '人工排空 / 降权',
              onSelect: () => setOverriding(row.original),
            },
            {
              label: '查看 SLA 详情',
              onSelect: () =>
                void navigate({
                  to: '/ops/health',
                  search: { channel_id: row.original.id } as never,
                }),
            },
            {
              label: '查看失败日志',
              onSelect: () =>
                void navigate({
                  to: '/ops/requests',
                  search: {
                    failed_channel_id: row.original.id,
                  } as never,
                }),
            },
            { label: '编辑', onSelect: () => setEditing(row.original) },
          ]}
        />
      ),
    },
  ]

  return (
    <PageLayout
      title='渠道'
      description='管理上游连接、凭据和限流。健康状态每 30 秒刷新一次。'
      actions={
        <div className='flex items-center gap-2'>
          <Button variant='outline' asChild>
            <Link to='/ops/health'>
              <HeartPulse /> 渠道健康监控
            </Link>
          </Button>
          <Button onClick={() => setCreating(true)}>
            <Plus /> 新建渠道
          </Button>
        </div>
      }
    >
      {healthQuery.isError && (
        <ErrorAlert
          error={healthQuery.error}
          onRetry={() => void healthQuery.refetch()}
        />
      )}
      <ResourceTable
        resource='channels'
        fetchPage={upstreamApi.listChannels}
        columns={columns}
        filters={filters}
        getRowId={(channel) => channel.id}
      />
      {creating && <ChannelDialog onClose={() => setCreating(false)} />}
      {editing && (
        <ChannelDialog channel={editing} onClose={() => setEditing(null)} />
      )}
      {overriding && (
        <RuntimeOverrideDialog
          channelId={overriding.id}
          channelName={overriding.name}
          currentOverride={healthById.get(overriding.id)?.runtime_override}
          onClose={() => setOverriding(null)}
        />
      )}
      <DetailSheet
        open={!!detail}
        title={detail?.name ?? '渠道详情'}
        onClose={() => setDetail(null)}
      >
        {detail && (
          <ChannelDetails channel={detail} health={healthById.get(detail.id)} />
        )}
      </DetailSheet>
      <DetailSheet
        open={!!testing}
        title={testing ? `测试连接：${testing.name}` : '测试连接'}
        onClose={() => {
          setTesting(null)
          setProbeModel('')
          setTestResult(null)
          setTestError(null)
        }}
      >
        {testing && (
          <div className='mb-4 flex flex-wrap items-end gap-2'>
            <div className='grid flex-1 gap-1'>
              <Label htmlFor='channel-probe-model'>上游探测模型（选填）</Label>
              <Input
                id='channel-probe-model'
                placeholder='留空探测模型列表，或填写模型名执行实时对话探测'
                value={probeModel}
                onChange={(event) => setProbeModel(event.target.value)}
              />
            </div>
            <Button
              size='sm'
              disabled={testMutation.isPending}
              onClick={() => runChannelTest(testing, probeModel)}
            >
              重新探测
            </Button>
            <Button
              size='sm'
              variant='outline'
              disabled={resetCircuitMutation.isPending}
              onClick={() => resetCircuitMutation.mutate(testing.id)}
            >
              重置熔断器
            </Button>
          </div>
        )}
        {testMutation.isPending && (
          <p className='text-sm text-muted-foreground'>
            正在执行实时上游连接探测、适配器预览与熔断健康检查…
          </p>
        )}
        {testError && (
          <Alert variant='destructive'>
            <AlertTitle>测试失败</AlertTitle>
            <AlertDescription>{testError}</AlertDescription>
          </Alert>
        )}
        {testResult && (
          <div className='space-y-4'>
            <Alert
              variant={
                testResult.ok || modelListUnavailable
                  ? 'default'
                  : 'destructive'
              }
            >
              <AlertTitle>{testTitle}</AlertTitle>
              <AlertDescription>
                同步状态：{testResult.sync_status} · 启用：
                {testResult.enabled ? '是' : '否'}
                {testResult.probe &&
                  ` · 探测 HTTP ${testResult.probe.http_status ?? 'ERR'}（${testResult.probe.latency_ms ?? 0} ms）`}
              </AlertDescription>
            </Alert>
            {testResult.probe && (
              <div className='space-y-2'>
                <h3 className='font-medium'>实时连通性探测</h3>
                <JsonView value={testResult.probe} />
              </div>
            )}
            {testResult.health && (
              <div className='space-y-2'>
                <h3 className='font-medium'>熔断器健康状态</h3>
                <JsonView value={testResult.health} />
              </div>
            )}
            <div className='space-y-2'>
              <h3 className='font-medium'>适配器预览结果</h3>
              <JsonView value={testResult.preview} />
            </div>
          </div>
        )}
      </DetailSheet>
    </PageLayout>
  )
}
