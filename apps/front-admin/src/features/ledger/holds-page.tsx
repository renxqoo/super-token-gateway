import { useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { type Hold } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { statusOptions } from '@/lib/status'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { BillingAccountFilter } from '@/features/shared/entity-filter'
import { BillingAccountName } from '@/features/shared/entity-name'

const filters: FilterField[] = [
  { key: 'state', label: '状态', options: statusOptions('hold') },
  {
    key: 'billing_account_id',
    label: '计费账户',
    control: BillingAccountFilter,
  },
]

export function HoldsPage() {
  const navigate = useNavigate()
  const columns: ColumnDef<Hold>[] = [
    {
      accessorKey: 'createdAt',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.createdAt),
    },
    {
      accessorKey: 'requestId',
      header: '请求 ID',
      cell: ({ row }) => <CopyableText value={row.original.requestId} />,
    },
    {
      accessorKey: 'billing_account_id',
      header: '计费账户',
      cell: ({ row }) => (
        <BillingAccountName id={row.original.billing_account_id} />
      ),
    },
    { accessorKey: 'model', header: '模型' },
    { accessorKey: 'operation', header: '操作类型' },
    {
      accessorKey: 'state',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='hold' value={row.original.state} />
      ),
    },
    {
      accessorKey: 'heldAtoms',
      header: '预扣金额',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.heldAtoms}
          currency={row.original.currency}
        />
      ),
    },
    {
      accessorKey: 'expiresAt',
      header: '过期时间',
      cell: ({ row }) => formatDateTime(row.original.expiresAt),
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <RowActions
          actions={[
            {
              label: '查看和处理',
              onSelect: () =>
                void navigate({
                  to: '/requests/$requestId',
                  params: { requestId: row.original.requestId },
                  search: { from: 'ledger' },
                }),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <PageLayout
      title='资金预扣'
      description='查看未结算和结果未知的请求。预扣金额使用计费账户的币种。'
    >
      <ResourceTable
        resource='holds'
        fetchPage={financeApi.listHolds}
        columns={columns}
        filters={filters}
        getRowId={(hold) => hold.requestId}
      />
    </PageLayout>
  )
}
