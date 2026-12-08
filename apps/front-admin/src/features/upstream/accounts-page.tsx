import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { upstreamApi } from '@/api'
import { Plus } from 'lucide-react'
import { type UpstreamAccount } from '@/api/upstream'
import { formatDateTime } from '@/lib/datetime'
import { statusOptions } from '@/lib/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { SyncBadge } from '@/components/display/sync-badge'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import {
  UpstreamAccountDialog,
  UpstreamAdjustDialog,
  UpstreamBalanceSheet,
  UpstreamRechargeDialog,
} from './account-dialogs'
import { UpstreamBalancesCell } from './upstream-balances-cell'

const filters: FilterField[] = [
  { key: 'search', label: '关键词（账户名称）' },
  { key: 'state', label: '状态', options: statusOptions('upstream') },
]

const dialogs = {
  edit: UpstreamAccountDialog,
  balance: UpstreamBalanceSheet,
  recharge: UpstreamRechargeDialog,
  adjust: UpstreamAdjustDialog,
}

type ActiveDialog = { name: keyof typeof dialogs; account: UpstreamAccount }

export function UpstreamAccountsPage() {
  const [creating, setCreating] = useState(false)
  const [active, setActive] = useState<ActiveDialog | null>(null)
  const Dialog = active && dialogs[active.name]

  const columns: ColumnDef<UpstreamAccount>[] = [
    { accessorKey: 'name', header: '账户名称' },
    {
      id: 'balances',
      header: '余额 / 已用',
      cell: ({ row }) => (
        <UpstreamBalancesCell
          balances={row.original.balances}
          onSelect={() => setActive({ name: 'balance', account: row.original })}
        />
      ),
    },
    {
      accessorKey: 'channel_count',
      header: '绑定渠道',
      cell: ({ row }) => {
        const count = row.original.channel_count
        if (count === undefined) return '—'
        return (
          <Link
            to='/channels'
            search={{ account_id: row.original.id }}
            className='text-sm text-primary underline-offset-4 hover:underline'
          >
            {count} 个渠道
          </Link>
        )
      },
    },
    {
      accessorKey: 'state',
      header: 'Console 状态',
      cell: ({ row }) => (
        <StatusBadge
          domain='upstream'
          value={row.original.console_state ?? row.original.state}
        />
      ),
    },
    {
      accessorKey: 'gateway_state',
      header: '网关状态',
      cell: ({ row }) =>
        row.original.gateway_state ? (
          <div className='flex flex-wrap items-center gap-1.5'>
            <StatusBadge domain='upstream' value={row.original.gateway_state} />
            {row.original.console_state &&
              row.original.gateway_state !== row.original.console_state && (
                <Badge variant='destructive'>状态漂移</Badge>
              )}
          </div>
        ) : (
          <span className='text-muted-foreground'>无法获取</span>
        ),
    },
    {
      accessorKey: 'syncStatus',
      header: '同步',
      cell: ({ row }) => <SyncBadge row={row.original} />,
    },
    {
      accessorKey: 'id',
      header: '账户 ID',
      cell: ({ row }) => <CopyableText value={row.original.id} />,
    },
    {
      accessorKey: 'updatedAt',
      header: '更新时间',
      cell: ({ row }) => formatDateTime(row.original.updatedAt),
    },
    {
      id: 'actions',
      cell: ({ row }) => {
        const open = (name: ActiveDialog['name']) => () =>
          setActive({ name, account: row.original })
        return (
          <RowActions
            actions={[
              { label: '查看余额', onSelect: open('balance') },
              { label: '编辑', onSelect: open('edit') },
              { label: '登记充值', onSelect: open('recharge') },
              { label: '调账', onSelect: open('adjust') },
            ]}
          />
        )
      },
    },
  ]

  return (
    <PageLayout
      title='上游账户'
      description='管理供应商账户的状态、余额、充值和调账。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus /> 新建账户
        </Button>
      }
    >
      <ResourceTable
        resource='upstream-accounts'
        fetchPage={upstreamApi.listAccounts}
        columns={columns}
        filters={filters}
        getRowId={(account) => account.id}
      />
      {creating && <UpstreamAccountDialog onClose={() => setCreating(false)} />}
      {active && Dialog && (
        <Dialog account={active.account} onClose={() => setActive(null)} />
      )}
    </PageLayout>
  )
}
