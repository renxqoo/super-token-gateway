import { useState } from 'react'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { type Transaction } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { statusOptions } from '@/lib/status'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type RowFilterField,
} from '@/components/resource-table'
import { BillingUnitFilter } from '@/features/shared/currency-select'
import {
  BillingAccountFilter,
  UpstreamAccountFilter,
} from '@/features/shared/entity-filter'
import {
  BillingAccountName,
  UpstreamAccountName,
} from '@/features/shared/entity-name'

const filters: RowFilterField<Transaction>[] = [
  { key: 'side', label: '账务方', options: statusOptions('side') },
  { key: 'kind', label: '类型', options: statusOptions('transaction') },
  {
    key: 'billing_account_id',
    label: '计费账户',
    control: BillingAccountFilter,
  },
  {
    key: 'account_id',
    label: '上游账户',
    control: UpstreamAccountFilter,
  },
  { key: 'entity_id', label: '业务对象 ID' },
  {
    key: 'currency',
    label: '币种',
    control: BillingUnitFilter,
    knownValuesFromRows: (rows) => rows.map((row) => row.currency),
  },
  { key: 'from', label: '开始时间', type: 'datetime' },
  { key: 'to', label: '结束时间', type: 'datetime' },
]

function TransactionDetails({ value }: { value: Transaction }) {
  return (
    <>
      <DetailList
        items={[
          { label: '流水 ID', value: <CopyableText value={value.id} /> },
          {
            label: '业务对象 ID',
            value: <CopyableText value={value.entity_id} />,
          },
          { label: '费用 ID', value: <CopyableText value={value.charge_id} /> },
          {
            label: '外部参考号',
            value: <CopyableText value={value.external_ref} />,
          },
          { label: '原因', value: value.reason },
        ]}
      />
      <div className='space-y-2'>
        <h3 className='font-medium'>请求内容</h3>
        <JsonView value={value.payload} />
      </div>
      <div className='space-y-2'>
        <h3 className='font-medium'>入账结果</h3>
        <JsonView value={value.receipt} />
      </div>
    </>
  )
}

const baseColumns: ColumnDef<Transaction>[] = [
  {
    accessorKey: 'created_at',
    header: '时间',
    cell: ({ row }) => formatDateTime(row.original.created_at),
  },
  {
    accessorKey: 'side',
    header: '账务方',
    cell: ({ row }) => <StatusBadge domain='side' value={row.original.side} />,
  },
  {
    accessorKey: 'kind',
    header: '类型',
    cell: ({ row }) => {
      const { kind, external_ref } = row.original
      if (
        kind === 'ADJUST' &&
        (external_ref.startsWith('point_refund:') ||
          external_ref.startsWith('point_bonus_refund:') ||
          external_ref.startsWith('restore:point_'))
      ) {
        return <StatusBadge domain='transaction' value='REFUND' />
      }
      return <StatusBadge domain='transaction' value={kind} />
    },
  },
  {
    id: 'account',
    header: '账户',
    cell: ({ row: { original } }) =>
      original.side === 'CUSTOMER' ? (
        <BillingAccountName
          id={original.billing_account_id}
          name={original.billing_account_name}
          currency={original.currency}
        />
      ) : (
        <UpstreamAccountName id={original.account_id} />
      ),
  },
  {
    accessorKey: 'amount_atoms',
    header: '金额',
    cell: ({ row: { original } }) => (
      <Amount atoms={original.amount_atoms} currency={original.currency} />
    ),
  },
  {
    accessorKey: 'external_ref',
    header: '外部参考号',
    cell: ({ row }) => <CopyableText value={row.original.external_ref} />,
  },
]

export function TransactionsPage() {
  const [detail, setDetail] = useState<Transaction | null>(null)
  const columns: ColumnDef<Transaction>[] = [
    ...baseColumns,
    {
      id: 'actions',
      cell: ({ row }) => (
        <RowActions
          actions={[
            { label: '查看详情', onSelect: () => setDetail(row.original) },
          ]}
        />
      ),
    },
  ]
  return (
    <PageLayout
      title='资金流水'
      description='查看客户侧和上游侧的入账、退款、充值与调账。'
    >
      <ResourceTable
        resource='transactions'
        fetchPage={financeApi.listTransactions}
        columns={columns}
        filters={filters}
        getRowId={(transaction) => transaction.id}
      />
      <DetailSheet
        open={!!detail}
        title='流水详情'
        onClose={() => setDetail(null)}
      >
        {detail && <TransactionDetails value={detail} />}
      </DetailSheet>
    </PageLayout>
  )
}
