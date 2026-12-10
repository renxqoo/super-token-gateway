import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { type BillingAccount } from '@/api/finance'
import { billingUnitLabel } from '@/lib/money'
import { Badge } from '@/components/ui/badge'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { SyncBadge } from '@/components/display/sync-badge'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { BillingUnitFilter } from '@/features/shared/currency-select'
import { AccountEditDialog } from './account-edit-dialog'
import { CreditPolicyPage } from './credit-policy-page'
import { walletRestrictions } from './freeze-reason'

const filters: FilterField[] = [
  { key: 'search', label: '关键词（账户/组织/ID）' },
  { key: 'currency', label: '扣费单位', control: BillingUnitFilter },
  {
    key: 'enabled',
    label: '启用状态',
    options: [
      { value: 'true', label: '启用' },
      { value: 'false', label: '停用' },
    ],
  },
  {
    key: 'frozen',
    label: '冻结状态',
    options: [
      { value: 'true', label: '已冻结' },
      { value: 'false', label: '未冻结' },
    ],
  },
  {
    key: 'has_debt',
    label: '欠款状态',
    options: [
      { value: 'true', label: '有欠款' },
      { value: 'false', label: '无欠款' },
    ],
  },
]

function BillingAccountsTable() {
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
        <Link
          to='/billing-accounts/$accountId'
          params={{ accountId: row.original.id }}
          className='font-medium text-primary underline underline-offset-4'
        >
          {row.original.name}
        </Link>
      ),
    },
    {
      accessorKey: 'org_name',
      header: '所属组织',
      cell: ({ row }) =>
        row.original.org_name ? (
          <div className='flex flex-wrap items-center gap-1.5'>
            <Link
              to='/organizations/$orgId'
              params={{ orgId: row.original.orgId }}
              className='text-primary underline-offset-4 hover:underline'
            >
              {row.original.org_name}
            </Link>
            {row.original.org_kind && (
              <Badge variant='outline' className='text-[11px]'>
                {row.original.org_kind === 'ENTERPRISE' ? '企业' : '个人'}
              </Badge>
            )}
          </div>
        ) : (
          <CopyableText value={row.original.orgId} />
        ),
    },
    {
      accessorKey: 'currency',
      header: '扣费单位',
      cell: ({ row }) => billingUnitLabel(row.original.currency),
    },
    {
      id: 'available_balance',
      header: '可用余额',
      cell: ({ row }) =>
        row.original.wallet ? (
          <div className='space-y-0.5'>
            <Amount
              atoms={row.original.wallet.available_atoms}
              currency={row.original.currency}
              compact
            />
            {row.original.enterpriseManaged && (
              <div className='text-[11px] text-muted-foreground'>
                企业总可用
              </div>
            )}
          </div>
        ) : (
          <span className='text-muted-foreground'>—</span>
        ),
    },
    {
      id: 'debt_and_freeze',
      header: '欠款 / 冻结',
      cell: ({ row }) => {
        const wallet = row.original.wallet
        if (!wallet) return <span className='text-muted-foreground'>—</span>
        const hasDebt = BigInt(wallet.debt_atoms) > 0n
        const restrictions = walletRestrictions(wallet)
        if (!hasDebt && restrictions.length === 0)
          return <span className='text-xs text-muted-foreground'>正常</span>
        return (
          <div className='flex flex-wrap items-center gap-1.5'>
            {hasDebt && (
              <Badge variant='destructive' className='tabular-nums'>
                欠{' '}
                <Amount
                  atoms={wallet.debt_atoms}
                  currency={row.original.currency}
                  compact
                  className='text-white'
                />
              </Badge>
            )}
            {restrictions.map((reason) => (
              <Badge key={reason} variant='destructive'>
                {reason}
              </Badge>
            ))}
          </div>
        )
      },
    },
    {
      accessorKey: 'active_key_count',
      header: '活跃 Key',
      cell: ({ row }) => row.original.active_key_count ?? '—',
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
      cell: ({ row }) => (row.original.enterpriseManaged ? '企业托管' : '普通'),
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
      cell: ({ row }) => (
        <SyncBadge
          row={row.original}
          lazyInactive={!row.original.enterpriseManaged}
        />
      ),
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
                  to: '/finance/flows',
                  search: { billing_account_id: row.original.id } as never,
                }),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <>
      <ResourceTable
        resource='billing-accounts'
        fetchPage={financeApi.listBillingAccounts}
        columns={columns}
        filters={filters}
        getRowId={(account) => account.id}
      />
      {editing && (
        <AccountEditDialog account={editing} onClose={() => setEditing(null)} />
      )}
    </>
  )
}

export function BillingAccountsPage() {
  return (
    <TabbedPageLayout
      title='计费账户'
      description='管理账户限流、钱包余额与按法币信用默认策略。点击账户名称可进入钱包详情。'
      ariaLabel='计费账户视图'
      defaultTab='accounts'
      tabs={[
        {
          value: 'accounts',
          label: '账户列表',
          content: <BillingAccountsTable />,
        },
        {
          value: 'credit-policy',
          label: '信用默认策略',
          content: <CreditPolicyPage />,
        },
      ]}
    />
  )
}
