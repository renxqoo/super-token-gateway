import { useMemo, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { billingApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { DataGrid } from '@gateway/console-ui/table'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import {
  type CreatedCursor,
  type TransactionChargeItem,
  type WalletTransaction,
  type WalletTransactionKind,
} from '@/api/billing'
import { statusLabel } from '@/lib/status'
import { StatusBadge } from '@/components/display/status-badge'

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

function txTotalDebitAtoms(tx: WalletTransaction): bigint {
  const netDelta =
    BigInt(tx.cash_delta_atoms) +
    BigInt(tx.grant_delta_atoms) +
    BigInt(tx.sub_delta_atoms)
  return netDelta < 0n ? -netDelta : netDelta
}

function TransactionChargesDialog({
  orgId,
  tx,
  onClose,
}: {
  orgId: string
  tx: WalletTransaction
  onClose: () => void
}) {
  const chargesQuery = useQuery({
    queryKey: ['client-transaction-charges', orgId, tx.id],
    queryFn: () => billingApi.getTransactionCharges(orgId, tx.id),
  })

  const chargeCols: ColumnDef<TransactionChargeItem>[] = [
    {
      accessorKey: 'request_id',
      header: '请求 ID',
      cell: ({ row }) => (
        <CopyableText
          value={row.original.request_id}
          className='font-mono text-xs'
        />
      ),
    },
    {
      id: 'model',
      header: '模型',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {row.original.model_public_id ?? row.original.model_id}
        </span>
      ),
    },
    {
      accessorKey: 'created_at',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      id: 'tokens',
      header: '输入 / 输出 Token',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {BigInt(row.original.input_tokens).toLocaleString('zh-CN')} /{' '}
          {BigInt(row.original.output_tokens).toLocaleString('zh-CN')}
        </span>
      ),
    },
    {
      accessorKey: 'customer_cost_atoms',
      header: '计费金额',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.customer_cost_atoms}
          currency={row.original.customer_currency}
          className='font-mono text-xs'
        />
      ),
    },
  ]

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className='max-h-[85svh] overflow-y-auto sm:max-w-4xl'>
        <DialogHeader>
          <DialogTitle>推理扣费批次明细</DialogTitle>
          <DialogDescription>
            流水 #{tx.balance_version} · {formatDateTime(tx.created_at)}
            ，展示该笔批次合并扣费对应的全部逐笔调用记录与核对总额。
          </DialogDescription>
        </DialogHeader>

        <QueryContent query={chargesQuery}>
          {({ transaction, items }) => {
            const batchDebit = txTotalDebitAtoms(transaction)
            const chargesSum = items.reduce(
              (acc, item) => acc + BigInt(item.customer_cost_atoms),
              0n
            )
            return (
              <div className='space-y-4'>
                <div className='flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3 text-xs'>
                  <div className='flex flex-wrap items-center gap-3'>
                    <span>
                      合并笔数：
                      <strong className='font-mono'>
                        {transaction.batch_count ?? items.length} 笔
                      </strong>
                    </span>
                    <span>
                      流水总扣费：
                      <strong className='font-mono'>
                        <Amount
                          atoms={batchDebit}
                          currency={transaction.currency}
                        />
                      </strong>
                    </span>
                    <span>
                      明细合计：
                      <strong className='font-mono'>
                        <Amount
                          atoms={chargesSum}
                          currency={transaction.currency}
                        />
                      </strong>
                    </span>
                    {batchDebit === chargesSum && items.length > 0 && (
                      <Badge variant='success' className='text-[10px]'>
                        账实完全一致
                      </Badge>
                    )}
                  </div>
                  <Button size='sm' variant='outline' asChild>
                    <Link to='/usage' onClick={onClose}>
                      前往用量与明细
                    </Link>
                  </Button>
                </div>

                <DataGrid
                  rows={items}
                  columns={chargeCols}
                  getRowId={(item) => item.id}
                  emptyText='暂未找到该批次对应的逐笔调用明细。'
                />
              </div>
            )
          }}
        </QueryContent>
      </DialogContent>
    </Dialog>
  )
}

export function TransactionsPanel({ orgId }: { orgId: string }) {
  const [kindFilter, setKindFilter] = useState<'ALL' | WalletTransactionKind>(
    'ALL'
  )
  const [selectedTx, setSelectedTx] = useState<WalletTransaction | null>(null)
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
      cell: ({ row }) => {
        const tx = row.original
        if (tx.kind === 'USAGE_BATCH') {
          const batchCount = tx.batch_count ?? 1
          if (batchCount > 1) {
            return (
              <Badge
                variant='secondary'
                className='font-mono text-[11px]'
                data-testid={`tx-batch-badge-${tx.id}`}
              >
                批次合并 {batchCount} 笔
              </Badge>
            )
          }
          const singleRef = tx.batch_request_ids?.[0] ?? tx.reference_id
          return singleRef ? (
            <CopyableText value={singleRef} className='font-mono text-xs' />
          ) : (
            <span className='text-xs text-muted-foreground'>—</span>
          )
        }
        return tx.reference_id ? (
          <CopyableText value={tx.reference_id} className='font-mono text-xs' />
        ) : (
          <span className='text-xs text-muted-foreground'>—</span>
        )
      },
    },
    {
      accessorKey: 'balance_version',
      header: '流水序号',
      cell: ({ row }) => (
        <span className='font-mono text-xs text-[var(--text-muted)]'>
          #{row.original.balance_version}
        </span>
      ),
    },
    {
      id: 'detail',
      header: '明细',
      cell: ({ row }) =>
        row.original.kind === 'USAGE_BATCH' ? (
          <Button
            size='sm'
            variant='ghost'
            onClick={() => setSelectedTx(row.original)}
          >
            查看明细
          </Button>
        ) : null,
    },
  ]

  return (
    <SectionCard
      title='资金流水'
      description='按时间倒序展示每一笔现金、赠金与订阅额度的账务变动明细。'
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
        {query.isError && (
          <ErrorAlert
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        )}
        {(!query.isError || query.data !== undefined) && (
          <DataGrid
            rows={rows}
            columns={columns}
            getRowId={(row) => row.id}
            loading={query.isPending}
            emptyText='暂无资金流水记录。'
          />
        )}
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
      {selectedTx && (
        <TransactionChargesDialog
          orgId={orgId}
          tx={selectedTx}
          onClose={() => setSelectedTx(null)}
        />
      )}
    </SectionCard>
  )
}
