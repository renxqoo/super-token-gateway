import { type ColumnDef } from '@tanstack/react-table'
import { type ConfigNode } from '@/api/shared'
import { formatDateTime } from '@/lib/datetime'
import { StatusBadge } from '@/components/display/status-badge'
import { DataGrid } from '@/components/resource-table'

const columns: ColumnDef<ConfigNode>[] = [
  { accessorKey: 'node_id', header: '节点' },
  {
    accessorKey: 'status',
    header: '状态',
    cell: ({ row }) => (
      <StatusBadge domain='node' value={row.original.status} />
    ),
  },
  { accessorKey: 'applied_epoch', header: '当前配置版本' },
  {
    accessorKey: 'applied_at',
    header: '生效时间',
    cell: ({ row }) => formatDateTime(row.original.applied_at),
  },
  {
    accessorKey: 'last_seen_at',
    header: '最近上报',
    cell: ({ row }) => formatDateTime(row.original.last_seen_at),
  },
]

export function ReleaseNodes({ nodes }: { nodes: ConfigNode[] }) {
  return (
    <DataGrid
      rows={nodes}
      columns={columns}
      getRowId={(node) => node.node_id}
      emptyText='没有需要确认的节点'
    />
  )
}
