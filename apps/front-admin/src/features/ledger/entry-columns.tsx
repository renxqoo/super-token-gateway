import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { type LedgerEntry } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'

export function ledgerEntryId(entry: LedgerEntry) {
  return `${entry.journal_id}:${entry.ordinal}`
}

export const ledgerEntryColumns: ColumnDef<LedgerEntry>[] = [
  {
    accessorKey: 'created_at',
    header: '时间',
    cell: ({ row }) => formatDateTime(row.original.created_at),
  },
  {
    accessorKey: 'journal_id',
    header: '凭证 ID',
    cell: ({ row }) => <CopyableText value={row.original.journal_id} />,
  },
  { accessorKey: 'ordinal', header: '行号' },
  {
    accessorKey: 'side',
    header: '账务方',
    cell: ({ row }) => <StatusBadge domain='side' value={row.original.side} />,
  },
  { accessorKey: 'kind', header: '类型' },
  { accessorKey: 'account', header: '科目' },
  {
    accessorKey: 'atoms',
    header: '金额',
    cell: ({ row: { original } }) => (
      <Amount atoms={original.atoms} currency={original.currency} />
    ),
  },
  {
    accessorKey: 'request_id',
    header: '请求',
    cell: ({ row: { original } }) =>
      original.request_id ? (
        <Link
          to='/requests/$requestId'
          params={{ requestId: original.request_id }}
          className='font-mono text-xs underline underline-offset-4'
        >
          {original.request_id.slice(0, 8)}
        </Link>
      ) : (
        '—'
      ),
  },
  {
    accessorKey: 'reference',
    header: '参考号',
    cell: ({ row }) => <CopyableText value={row.original.reference} />,
  },
]
