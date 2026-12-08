import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { type EnterpriseOverrun } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { PageLayout } from '@/components/page/page-layout'
import { ResourceTable, type FilterField } from '@/components/resource-table'
import { BillingAccountFilter } from '@/features/shared/entity-filter'
import { BillingAccountName } from '@/features/shared/entity-name'

const filters: FilterField[] = [
  {
    key: 'billing_account_id',
    label: '计费账户',
    control: BillingAccountFilter,
  },
]

const columns: ColumnDef<EnterpriseOverrun>[] = [
  {
    accessorKey: 'created_at',
    header: '时间',
    cell: ({ row }) => formatDateTime(row.original.created_at),
  },
  {
    accessorKey: 'request_id',
    header: '请求',
    cell: ({ row }) => (
      <Link
        to='/requests/$requestId'
        params={{ requestId: row.original.request_id }}
        className='font-mono text-xs underline underline-offset-4'
      >
        {row.original.request_id.slice(0, 8)}
      </Link>
    ),
  },
  {
    accessorKey: 'billing_account_id',
    header: '计费账户',
    cell: ({ row }) => (
      <BillingAccountName id={row.original.billing_account_id} />
    ),
  },
  {
    accessorKey: 'member_id',
    header: '成员 ID',
    cell: ({ row }) => <CopyableText value={row.original.member_id} />,
  },
  {
    accessorKey: 'authorized_atoms',
    header: '授权金额',
    cell: ({ row: { original } }) => (
      <Amount atoms={original.authorized_atoms} currency={original.currency} />
    ),
  },
  {
    accessorKey: 'actual_atoms',
    header: '实际金额',
    cell: ({ row: { original } }) => (
      <Amount atoms={original.actual_atoms} currency={original.currency} />
    ),
  },
  {
    accessorKey: 'overrun_atoms',
    header: '超额',
    cell: ({ row: { original } }) => (
      <Amount atoms={original.overrun_atoms} currency={original.currency} />
    ),
  },
]

export function EnterpriseOverrunsPage() {
  return (
    <PageLayout
      title='企业超额'
      description='查看实际费用超过授权金额的企业请求。'
    >
      <ResourceTable
        resource='enterprise-overruns'
        fetchPage={financeApi.listOverruns}
        columns={columns}
        filters={filters}
        getRowId={(item) => item.request_id}
        emptyText='没有超额请求'
      />
    </PageLayout>
  )
}
