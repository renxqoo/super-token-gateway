import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { type LedgerEntry } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { statusMeta } from '@/lib/status'
import { Badge } from '@/components/ui/badge'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'

export function ledgerEntryId(entry: LedgerEntry) {
  return `${entry.journal_id}:${entry.ordinal}`
}

function formatLedgerAccount(account: string): string {
  if (account === 'system:revenue') return '平台收入'
  if (account === 'system:receivable') return '客户应收/欠款'
  if (account === 'system:funding') return '客户充值/赠金资金池'
  if (account === 'system:moderation_loss') return '内容审核平台承担'
  if (account === 'system:grant') return '平台赠金支出'
  if (account === 'system:cash') return '客户现金资金池'
  if (account === 'system:adjustment') return '客户调账科目'
  if (account === 'system:expired') return '过期额度核销'
  if (account === 'upstream:expense') return '上游成本支出'
  if (account === 'upstream:available') return '上游可用余额'
  if (account === 'upstream:balance') return '上游可用余额'
  if (account === 'upstream:reserved') return '上游预占余额'
  if (account === 'upstream:funding') return '上游充值资金池'
  if (account === 'upstream:adjustment') return '上游调账科目'
  if (account === 'wallet:available') return '钱包可用余额'
  if (account === 'wallet:reserved') return '钱包预占余额'
  const lotMatch = /^lot:([^:]+):(.+)$/.exec(account)
  if (lotMatch) {
    const [, lotId, bucket] = lotMatch
    const bucketLabels: Record<string, string> = {
      available: '批次可用额度',
      reserved: '批次预占额度',
      spent: '批次已用额度',
      expired: '批次过期额度',
    }
    return `${bucketLabels[bucket] ?? bucket}（${lotId.slice(0, 8)}）`
  }
  return account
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
  {
    accessorKey: 'kind',
    header: '类型',
    cell: ({ row }) => (
      <span title={row.original.kind}>
        {statusMeta('ledgerEntryKind', row.original.kind).label}
      </span>
    ),
  },
  {
    accessorKey: 'account',
    header: '科目',
    cell: ({ row }) => (
      <span title={row.original.account}>
        {formatLedgerAccount(row.original.account)}
      </span>
    ),
  },
  {
    accessorKey: 'atoms',
    header: '发生额',
    cell: ({ row: { original } }) => {
      const negative = original.atoms.startsWith('-')
      return (
        <div className='flex items-center gap-1.5'>
          <Badge
            variant='outline'
            className={
              negative
                ? 'border-amber-500/40 px-1 py-0 text-[10px] text-amber-700 dark:text-amber-300'
                : 'border-emerald-500/40 px-1 py-0 text-[10px] text-emerald-700 dark:text-emerald-300'
            }
          >
            {negative ? '减' : '增'}
          </Badge>
          <Amount atoms={original.atoms} currency={original.currency} />
        </div>
      )
    },
  },
  {
    accessorKey: 'request_id',
    header: '请求',
    cell: ({ row: { original } }) =>
      original.request_id ? (
        <Link
          to='/requests/$requestId'
          params={{ requestId: original.request_id }}
          search={{ from: 'ledger' }}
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
