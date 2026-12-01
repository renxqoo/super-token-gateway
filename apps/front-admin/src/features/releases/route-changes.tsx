import { type ColumnDef } from '@tanstack/react-table'
import { type RouteReleaseChange } from '@/api/releases'
import { CopyableText } from '@/components/display/copyable-text'
import { DataGrid } from '@/components/resource-table'

const columns: ColumnDef<RouteReleaseChange>[] = [
  {
    id: 'route',
    header: '路由 ID',
    cell: ({ row }) => <CopyableText value={row.original.after.id} />,
  },
  {
    id: 'priority',
    header: '优先级',
    cell: ({ row: { original } }) =>
      `${original.before.priority} → ${original.after.priority}`,
  },
  {
    id: 'weight',
    header: '权重',
    cell: ({ row: { original } }) =>
      `${original.before.weight} → ${original.after.weight}`,
  },
]

export function RouteChanges({ changes }: { changes: RouteReleaseChange[] }) {
  return (
    <DataGrid
      rows={changes}
      columns={columns}
      getRowId={({ after }) => after.id}
      emptyText='没有变更'
    />
  )
}
