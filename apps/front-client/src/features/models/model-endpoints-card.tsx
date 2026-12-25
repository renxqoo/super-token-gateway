import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { observabilityApi } from '@/api'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { DataGrid } from '@gateway/console-ui/table'
import { Badge } from '@gateway/console-ui/ui/badge'
import { ShieldCheck } from 'lucide-react'
import { type ModelEndpointItem } from '@/api/observability'
import { StatusBadge } from '@/components/display/status-badge'

type EndpointRow = ModelEndpointItem & {
  row_key: string
}

export function ModelEndpointsCard({
  modelPublicId,
  currency,
  enabled,
}: {
  modelPublicId: string
  currency: string
  enabled: boolean
}) {
  const query = useQuery({
    queryKey: ['client-model-endpoints', modelPublicId, currency],
    queryFn: () =>
      observabilityApi.getModelEndpoints(modelPublicId, { currency }),
    enabled,
  })

  const rows = useMemo<EndpointRow[]>(
    () =>
      (query.data?.endpoints ?? []).map((item, idx) => ({
        ...item,
        row_key: `${idx}:${item.provider_name}:${item.tag}:${item.name}`,
      })),
    [query.data]
  )

  const columns: ColumnDef<EndpointRow>[] = [
    {
      accessorKey: 'name',
      header: '上游端点 / 提供商',
      cell: ({ row }) => (
        <div className='space-y-0.5'>
          <div className='font-medium'>{row.original.name}</div>
          <div className='flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground'>
            <span>{row.original.provider_name}</span>
            <Badge variant='outline' className='font-mono text-[10px]'>
              {row.original.tag}
            </Badge>
          </div>
        </div>
      ),
    },
    {
      accessorKey: 'operations',
      header: '支持操作',
      cell: ({ row }) =>
        row.original.operations.length > 0 ? (
          <div className='flex flex-wrap gap-1'>
            {row.original.operations.map((op) => (
              <Badge
                key={op}
                variant='secondary'
                className='font-mono text-[10px]'
              >
                {op}
              </Badge>
            ))}
          </div>
        ) : (
          <span className='text-xs text-muted-foreground'>—</span>
        ),
    },
    {
      accessorKey: 'context_window',
      header: '上下文 / 最大输出',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {row.original.context_window.toLocaleString()} /{' '}
          {row.original.max_output_tokens.toLocaleString()}
        </span>
      ),
    },
    {
      id: 'privacy',
      header: '数据留存策略',
      cell: ({ row }) => (
        <div className='flex flex-wrap items-center gap-1.5'>
          {row.original.zdr && (
            <Badge className='gap-1 bg-emerald-600 text-white hover:bg-emerald-600'>
              <ShieldCheck className='size-3' />
              ZDR
            </Badge>
          )}
          <StatusBadge
            domain='dataCollection'
            value={row.original.data_collection}
          />
        </div>
      ),
    },
    {
      accessorKey: 'region',
      header: '地域',
      cell: ({ row }) =>
        row.original.region ? (
          <Badge variant='outline' className='font-mono text-xs'>
            {row.original.region}
          </Badge>
        ) : (
          <span className='text-xs text-muted-foreground'>全局 / 默认</span>
        ),
    },
    {
      id: 'latency',
      header: '24h 延迟 / TTFT',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {row.original.latency_ms !== null
            ? `${row.original.latency_ms} ms`
            : '—'}{' '}
          / {row.original.ttft_ms !== null ? `${row.original.ttft_ms} ms` : '—'}
        </span>
      ),
    },
  ]

  return (
    <SectionCard
      title='可用上游端点'
      description='实时展示该模型当前处于健康可调度状态的上游路由端点、零数据保留（ZDR）承诺与近 24 小时延迟观测。'
    >
      <QueryContent query={query}>
        {() => (
          <DataGrid
            rows={rows}
            columns={columns}
            getRowId={(row) => row.row_key}
            emptyText='当前暂无可用上游端点。'
          />
        )}
      </QueryContent>
    </SectionCard>
  )
}
