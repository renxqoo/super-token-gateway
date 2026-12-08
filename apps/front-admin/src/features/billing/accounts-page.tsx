import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { type BillingAccount } from '@/api/finance'
import { billingUnitLabel } from '@/lib/money'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { SyncBadge } from '@/components/display/sync-badge'
import { PageLayout } from '@/components/page/page-layout'
import { ResourceTable, RowActions } from '@/components/resource-table'
import { AccountEditDialog } from './account-edit-dialog'

export function BillingAccountsPage() {
  const navigate = useNavigate()
  const [editing, setEditing] = useState<BillingAccount | null>(null)
  const openWallet = (account: BillingAccount) =>
    void navigate({
      to: '/billing-accounts/$accountId',
      params: { accountId: account.id },
    })

  const columns: ColumnDef<BillingAccount>[] = [
    {
      accessorKey: 'name',
      header: '账户名称',
      cell: ({ row }) => (
        <Button
          variant='link'
          className='h-auto p-0'
          onClick={() => openWallet(row.original)}
        >
          {row.original.name}
        </Button>
      ),
    },
    {
      accessorKey: 'currency',
      header: '扣费单位',
      cell: ({ row }) => billingUnitLabel(row.original.currency),
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='enabled' value={row.original.enabled} />
      ),
    },
    {
      accessorKey: 'enterpriseManaged',
      header: '类型',
      cell: ({ row }) => (row.original.enterpriseManaged ? '企业' : '普通'),
    },
    {
      id: 'limits',
      header: 'RPM / TPM / 并发',
      cell: ({ row }) =>
        `${row.original.rpm} / ${row.original.tpm} / ${row.original.concurrency}`,
    },
    {
      accessorKey: 'syncStatus',
      header: '同步',
      cell: ({ row }) => <SyncBadge row={row.original} />,
    },
    {
      accessorKey: 'orgId',
      header: '组织 ID',
      cell: ({ row }) => <CopyableText value={row.original.orgId} />,
    },
    {
      accessorKey: 'id',
      header: '账户 ID',
      cell: ({ row }) => <CopyableText value={row.original.id} />,
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <RowActions
          actions={[
            { label: '查看钱包', onSelect: () => openWallet(row.original) },
            { label: '编辑', onSelect: () => setEditing(row.original) },
            {
              label: '查看费用',
              onSelect: () =>
                void navigate({
                  to: '/charges',
                  search: { billing_account_id: row.original.id },
                }),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <PageLayout
      title='计费账户'
      description='管理限流和密钥限制。点击账户名称可以进入钱包，进行充值、调账或冻结。'
    >
      <ResourceTable
        resource='billing-accounts'
        fetchPage={financeApi.listBillingAccounts}
        columns={columns}
        getRowId={(account) => account.id}
      />
      {editing && (
        <AccountEditDialog account={editing} onClose={() => setEditing(null)} />
      )}
    </PageLayout>
  )
}
