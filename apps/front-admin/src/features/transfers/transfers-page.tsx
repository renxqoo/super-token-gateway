import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import type { ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import type { AdminTransfer } from '@gateway/contracts/wallet-transfers'
import { Plus } from 'lucide-react'
import { formatDateTime } from '@/lib/datetime'
import { lotKindLabel } from '@/lib/money'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { PageLayout } from '@/components/page/page-layout'
import { ResourceTable } from '@/components/resource-table'
import { TransferForm } from './transfer-form'

function party(row: AdminTransfer, side: 'source' | 'target') {
  return (
    <div>
      <div className='font-medium'>{row[`${side}_account_name`]}</div>
      <div className='text-xs text-muted-foreground'>
        {row[`${side}_email`]}
      </div>
    </div>
  )
}

const columns: ColumnDef<AdminTransfer>[] = [
  {
    accessorKey: 'created_at',
    header: '划转时间',
    cell: ({ row }) => formatDateTime(row.original.created_at),
  },
  {
    accessorKey: 'id',
    header: '划转单号',
    cell: ({ row }) => <CopyableText value={row.original.id} />,
  },
  {
    id: 'source',
    header: '转出账户 / 用户',
    cell: ({ row }) => party(row.original, 'source'),
  },
  {
    id: 'target',
    header: '转入账户 / 用户',
    cell: ({ row }) => party(row.original, 'target'),
  },
  {
    accessorKey: 'amount_atoms',
    header: '划转金额',
    cell: ({ row }) => (
      <Amount
        atoms={row.original.amount_atoms}
        currency={row.original.currency}
      />
    ),
  },
  {
    id: 'status',
    header: '状态',
    cell: () => <Badge variant='secondary'>已完成</Badge>,
  },
  { accessorKey: 'actor_email', header: '操作人' },
]

function TransferDetails({ value }: { value: AdminTransfer }) {
  return (
    <>
      <DetailList
        items={[
          { label: '划转单号', value: <CopyableText value={value.id} /> },
          {
            label: '参考号',
            value: <CopyableText value={value.external_ref} />,
          },
          {
            label: '划转金额',
            value: (
              <Amount atoms={value.amount_atoms} currency={value.currency} />
            ),
          },
          { label: '资金类型', value: lotKindLabel('CASH', value.currency) },
          { label: '操作人', value: value.actor_email },
          { label: '划转时间', value: formatDateTime(value.created_at) },
        ]}
      />
      {(['source', 'target'] as const).map((side) => (
        <section key={side} className='space-y-3 rounded-lg border p-4'>
          <h3 className='text-sm font-semibold'>
            {side === 'source' ? '转出方' : '转入方'}
          </h3>
          <DetailList
            items={[
              { label: '账户 / 用户', value: party(value, side) },
              {
                label: '计费账户 ID',
                value: <CopyableText value={value[`${side}_account_id`]} />,
              },
              {
                label: '划转前可用余额',
                value: (
                  <Amount
                    atoms={value[`${side}_before_atoms`]}
                    currency={value.currency}
                  />
                ),
              },
              {
                label: '划转后可用余额',
                value: (
                  <Amount
                    atoms={value[`${side}_after_atoms`]}
                    currency={value.currency}
                  />
                ),
              },
            ]}
          />
        </section>
      ))}
      <DetailList
        className='sm:grid-cols-1'
        items={[{ label: '划转原因', value: value.reason }]}
      />
      <Button asChild variant='outline'>
        <Link
          to='/finance/ledger'
          search={{ tab: 'entries', journal_id: value.id }}
        >
          查看双方账本分录
        </Link>
      </Button>
    </>
  )
}

export function TransfersPage() {
  const [editing, setEditing] = useState(false)
  const [detail, setDetail] = useState<AdminTransfer | null>(null)
  return (
    <PageLayout
      title='资金划转'
      description='仅支持在不同用户的同币种计费账户之间划转现金或付费积分。'
      actions={
        <Button onClick={() => setEditing(true)}>
          <Plus />
          新建划转
        </Button>
      }
    >
      <ResourceTable
        resource='transfers'
        fetchPage={financeApi.listTransfers}
        getRowId={(row) => row.id}
        filters={[{ key: 'reference', label: '划转单号或参考号' }]}
        columns={[
          ...columns,
          {
            id: 'actions',
            cell: ({ row }) => (
              <Button variant='link' onClick={() => setDetail(row.original)}>
                查看详情
              </Button>
            ),
          },
        ]}
        emptyText='暂无划转记录'
      />
      {editing && <TransferForm onClose={() => setEditing(false)} />}
      <DetailSheet
        open={!!detail}
        title='划转详情'
        description='已完成 · 双方余额按入账时记录'
        onClose={() => setDetail(null)}
      >
        {detail && <TransferDetails value={detail} />}
      </DetailSheet>
    </PageLayout>
  )
}
