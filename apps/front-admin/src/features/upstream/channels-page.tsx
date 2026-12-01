import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { upstreamApi } from '@/api'
import { Plus } from 'lucide-react'
import { type Channel, type ChannelHealth } from '@/api/upstream'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { ErrorAlert } from '@/components/display/error-alert'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { SyncBadge } from '@/components/display/sync-badge'
import { PageLayout } from '@/components/page/page-layout'
import { ResourceTable, RowActions } from '@/components/resource-table'
import { UpstreamAccountName } from '@/features/shared/entity-name'
import { ChannelDialog } from './channel-dialog'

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
            label: '平均延迟（EWMA）',
            value:
              health?.ewma_latency_ms == null
                ? '—'
                : `${Math.round(health.ewma_latency_ms)} ms`,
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
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Channel | null>(null)
  const [detail, setDetail] = useState<Channel | null>(null)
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

  const columns: ColumnDef<Channel>[] = [
    { accessorKey: 'name', header: '渠道名称' },
    { accessorKey: 'kind', header: '类型' },
    {
      accessorKey: 'accountId',
      header: '上游账户',
      cell: ({ row }) => <UpstreamAccountName id={row.original.accountId} />,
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
      header: '健康状态',
      cell: ({ row }) => (
        <StatusBadge
          domain='channelHealth'
          value={healthById.get(row.original.id)?.state}
        />
      ),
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
        <Button onClick={() => setCreating(true)}>
          <Plus /> 新建渠道
        </Button>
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
        getRowId={(channel) => channel.id}
      />
      {creating && <ChannelDialog onClose={() => setCreating(false)} />}
      {editing && (
        <ChannelDialog channel={editing} onClose={() => setEditing(null)} />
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
    </PageLayout>
  )
}
