import { useMemo, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { billingApi } from '@/api'
import {
  type CreatedCursor,
  type WalletTransaction,
  type WalletTransactionKind,
} from '@/api/billing'
import { formatDateTime } from '@/lib/datetime'
import { statusLabel } from '@/lib/status'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'

const txKinds: WalletTransactionKind[] = [
  'TOPUP',
  'USAGE_BATCH',
  'CHARGE_REFUND',
  'REFUND',
  'CHARGEBACK',
  'GRANT_CREDIT',
  'GRANT_EXPIRE',
  'SUBSCRIPTION_GRANT',
  'SUBSCRIPTION_RESET',
  'SUBSCRIPTION_EXPIRE',
  'REDEEM',
  'REFERRAL_REWARD',
  'REFERRAL_CLAWBACK',
  'ADMIN_ADJUST',
]

export function TransactionsPanel({ orgId }: { orgId: string }) {
  const [kindFilter, setKindFilter] = useState<'ALL' | WalletTransactionKind>(
    'ALL'
  )
  const activeKind = kindFilter !== 'ALL' ? kindFilter : undefined

  const query = useInfiniteQuery({
    queryKey: ['client-transactions', orgId, activeKind],
    initialPageParam: null as CreatedCursor | null,
    queryFn: ({ pageParam }) =>
      billingApi.listTransactions(orgId, {
        limit: 50,
        ...(activeKind ? { kind: activeKind } : {}),
        ...(pageParam ?? {}),
      }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  })

  const rows = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data]
  )

  const columns: ColumnDef<WalletTransaction>[] = [
    {
      accessorKey: 'created_at',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'kind',
      header: '流水类型',
      cell: ({ row }) => (
        <StatusBadge domain='transactionKind' value={row.original.kind} />
      ),
    },
    {
      accessorKey: 'cash_delta_atoms',
      header: '现金变动',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.cash_delta_atoms}
          currency={row.original.currency}
          showSign
          className='font-mono text-xs'
        />
      ),
    },
    {
      accessorKey: 'grant_delta_atoms',
      header: '赠金变动',
      cell: ({ row }) => (
        <div className='space-y-1'>
          <Amount
            atoms={row.original.grant_delta_atoms}
            currency={row.original.currency}
            showSign
            className='font-mono text-xs'
          />
          {row.original.grant_breakdown.length > 0 && (
            <div className='flex flex-wrap gap-1'>
              {row.original.grant_breakdown.map((entry) => (
                <span
                  key={`${entry.grant_id}:${entry.delta_atoms}`}
                  className='inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground'
                  title={`赠金批次 ${entry.grant_id}`}
                >
                  <span>#{entry.grant_id.slice(0, 6)}</span>
                  <Amount
                    atoms={entry.delta_atoms}
                    currency={row.original.currency}
                    showSign
                  />
                </span>
              ))}
            </div>
          )}
        </div>
      ),
    },
    {
      accessorKey: 'sub_delta_atoms',
      header: '订阅变动',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.sub_delta_atoms}
          currency={row.original.currency}
          showSign
          className='font-mono text-xs'
        />
      ),
    },
    {
      id: 'reference',
      header: '关联单号',
      cell: ({ row }) =>
        row.original.reference_id ? (
          <CopyableText
            value={row.original.reference_id}
            className='font-mono text-xs'
          />
        ) : (
          <span className='text-xs text-muted-foreground'>—</span>
        ),
    },
    {
      accessorKey: 'balance_version',
      header: '账本版本',
      cell: ({ row }) => (
        <span className='font-mono text-xs text-muted-foreground'>
          v{row.original.balance_version}
        </span>
      ),
    },
  ]

  return (
    <SectionCard
      title='钱包资金流水（Keyset 分页）'
      description='按时间倒序展示每一笔现金、赠金与订阅额度的原子账本变动。'
      actions={
        <Select
          value={kindFilter}
          onValueChange={(value) =>
            setKindFilter(value as 'ALL' | WalletTransactionKind)
          }
        >
          <SelectTrigger
            className='h-8 w-44 text-xs'
            aria-label='按流水类型筛选'
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部类型</SelectItem>
            {txKinds.map((kind) => (
              <SelectItem key={kind} value={kind}>
                {statusLabel('transactionKind', kind)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    >
      <div className='space-y-3'>
        <DataGrid
          rows={rows}
          columns={columns}
          getRowId={(row) => row.id}
          loading={query.isPending}
          emptyText='暂无资金流水记录。'
        />
        {query.hasNextPage && (
          <div className='flex justify-center'>
            <Button
              variant='outline'
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {query.isFetchingNextPage ? '加载中…' : '加载更多流水'}
            </Button>
          </div>
        )}
      </div>
    </SectionCard>
  )
}
