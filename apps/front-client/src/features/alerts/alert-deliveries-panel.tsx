import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { alertsApi } from '@/api'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { JsonView } from '@gateway/console-ui/display/json-view'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { DataGrid } from '@gateway/console-ui/table'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import {
  type AlertDelivery,
  type AlertDeliveryStatus,
  type AlertRule,
} from '@/api/alerts'
import { statusLabel } from '@/lib/status'
import { StatusBadge } from '@/components/display/status-badge'

export function AlertDeliveriesPanel({
  orgId,
  rules,
}: {
  orgId: string
  rules: AlertRule[]
}) {
  const [statusFilter, setStatusFilter] = useState<'ALL' | AlertDeliveryStatus>(
    'ALL'
  )
  const [ruleFilter, setRuleFilter] = useState('ALL')
  const [selected, setSelected] = useState<AlertDelivery | null>(null)

  const deliveriesQuery = useQuery({
    queryKey: ['client-alert-deliveries', orgId, statusFilter, ruleFilter],
    queryFn: () =>
      alertsApi.listDeliveries(orgId, {
        limit: 100,
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
        ...(ruleFilter !== 'ALL' ? { rule_id: ruleFilter } : {}),
      }),
  })

  const columns: ColumnDef<AlertDelivery>[] = [
    {
      accessorKey: 'created_at',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'channel',
      header: '通道',
      cell: ({ row }) => (
        <StatusBadge
          domain='alertDeliveryChannel'
          value={row.original.channel}
        />
      ),
    },
    {
      accessorKey: 'status',
      header: '投递状态',
      cell: ({ row }) => (
        <StatusBadge domain='alertDeliveryStatus' value={row.original.status} />
      ),
    },
    {
      accessorKey: 'attempts',
      header: '尝试次数',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>{row.original.attempts}</span>
      ),
    },
    {
      accessorKey: 'last_http_status',
      header: 'HTTP 状态',
      cell: ({ row }) =>
        row.original.last_http_status !== null ? (
          <Badge variant='outline' className='font-mono text-xs'>
            {row.original.last_http_status}
          </Badge>
        ) : (
          <span className='text-xs text-muted-foreground'>—</span>
        ),
    },
    {
      accessorKey: 'last_error',
      header: '错误信息',
      cell: ({ row }) =>
        row.original.last_error ? (
          <span
            className='block max-w-xs truncate font-mono text-xs text-destructive'
            title={row.original.last_error}
          >
            {row.original.last_error}
          </span>
        ) : (
          <span className='text-xs text-muted-foreground'>—</span>
        ),
    },
    {
      accessorKey: 'delivered_at',
      header: '送达时间',
      cell: ({ row }) => formatDateTime(row.original.delivered_at),
    },
    {
      id: 'detail',
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='ghost'
          onClick={() => setSelected(row.original)}
        >
          详情
        </Button>
      ),
    },
  ]

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <Select
          value={statusFilter}
          onValueChange={(value) =>
            setStatusFilter(value as 'ALL' | AlertDeliveryStatus)
          }
        >
          <SelectTrigger className='w-36' aria-label='按投递状态筛选'>
            <SelectValue placeholder='全部状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部状态</SelectItem>
            <SelectItem value='DELIVERED'>已送达</SelectItem>
            <SelectItem value='PENDING'>待投递</SelectItem>
            <SelectItem value='FAILED'>投递失败</SelectItem>
          </SelectContent>
        </Select>

        <Select value={ruleFilter} onValueChange={setRuleFilter}>
          <SelectTrigger className='w-56' aria-label='按规则筛选'>
            <SelectValue placeholder='全部告警规则' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部告警规则</SelectItem>
            {rules.map((rule) => (
              <SelectItem key={rule.id} value={rule.id}>
                {statusLabel('alertRuleKind', rule.kind)} ({rule.id.slice(0, 8)}
                )
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <QueryContent query={deliveriesQuery}>
        {({ items }) => (
          <DataGrid
            rows={items}
            columns={columns}
            getRowId={(row) => row.id}
            emptyText='暂无告警投递记录。'
          />
        )}
      </QueryContent>

      {selected && (
        <DetailSheet
          open
          title='告警投递详情'
          description='查看通知投递状态、HTTP 响应与实际推送的 Webhook 载荷。'
          onClose={() => setSelected(null)}
        >
          <DetailList
            items={[
              { label: '投递 ID', value: <CopyableText value={selected.id} /> },
              {
                label: '关联规则 ID',
                value: <CopyableText value={selected.rule_id} />,
              },
              {
                label: '通知通道',
                value: (
                  <StatusBadge
                    domain='alertDeliveryChannel'
                    value={selected.channel}
                  />
                ),
              },
              {
                label: '状态',
                value: (
                  <StatusBadge
                    domain='alertDeliveryStatus'
                    value={selected.status}
                  />
                ),
              },
              { label: '尝试次数', value: String(selected.attempts) },
              {
                label: 'HTTP 状态',
                value:
                  selected.last_http_status !== null
                    ? String(selected.last_http_status)
                    : '—',
              },
              { label: '错误信息', value: selected.last_error ?? '—' },
              { label: '创建时间', value: formatDateTime(selected.created_at) },
              {
                label: '下次重试时间',
                value: formatDateTime(selected.next_attempt_at),
              },
              {
                label: '送达时间',
                value: formatDateTime(selected.delivered_at),
              },
            ]}
          />
          <div className='space-y-2'>
            <h3 className='text-sm font-semibold'>通知载荷</h3>
            <JsonView value={selected.payload} />
          </div>
        </DetailSheet>
      )}
    </div>
  )
}
