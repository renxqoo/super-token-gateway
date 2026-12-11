import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { upstreamApi } from '@/api'
import { Plus } from 'lucide-react'
import { type Channel, type UpstreamAccount } from '@/api/upstream'
import { formatDateTime } from '@/lib/datetime'
import { statusOptions } from '@/lib/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/display/status-badge'
import { SyncBadge } from '@/components/display/sync-badge'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { UpstreamAccountDetails } from './account-details'
import { UpstreamAccountDialog, UpstreamAdjustDialog } from './account-dialogs'
import { ChannelDialog } from './channel-dialog'
import { UpstreamBalancesCell } from './upstream-balances-cell'
import { VerifyChannelDialog } from './verify-channel-dialog'

const filters: FilterField[] = [
  { key: 'search', label: '账户名称或 ID' },
  { key: 'state', label: '状态', options: statusOptions('upstream') },
]

type AccountAction = 'detail' | 'edit' | 'adjust'
type ActiveDialog =
  | { name: 'create' }
  | { name: AccountAction; account: UpstreamAccount }
  | { name: 'configure'; account: UpstreamAccount; channel?: Channel }
  | { name: 'verify'; account: UpstreamAccount; channel: Channel }

export function UpstreamAccountsPage() {
  const [active, setActive] = useState<ActiveDialog | null>(null)
  function close() {
    setActive(null)
  }

  const columns: ColumnDef<UpstreamAccount>[] = [
    {
      accessorKey: 'name',
      header: '账户名称',
      cell: ({ row }) => (
        <div className='space-y-0.5'>
          <Button
            variant='link'
            className='h-auto p-0 text-left font-medium whitespace-normal'
            onClick={() => setActive({ name: 'detail', account: row.original })}
          >
            {row.original.name}
          </Button>
          <div
            className='font-mono text-xs text-muted-foreground'
            title={row.original.id}
          >
            {row.original.id.slice(-8)}
          </div>
        </div>
      ),
    },
    {
      id: 'balances',
      header: '本地可用资金',
      cell: ({ row }) => (
        <UpstreamBalancesCell
          balances={row.original.balances}
          onSelect={() => setActive({ name: 'detail', account: row.original })}
        />
      ),
    },
    {
      accessorKey: 'channel_count',
      header: '渠道',
      cell: ({ row }) => {
        const { channel_count: count, enabled_channel_count: enabled } =
          row.original
        if (count === undefined) return '—'
        return (
          <Link
            to='/channels'
            search={{ account_id: row.original.id }}
            className='text-sm text-primary underline-offset-4 hover:underline'
          >
            {enabled === undefined
              ? `${count} 个渠道`
              : `已启用 ${enabled} / ${count}`}
          </Link>
        )
      },
    },
    {
      id: 'onboarding',
      header: '接入进度',
      cell: ({ row: { original: account } }) => {
        const status =
          account.channel_count === 0
            ? '待配置'
            : account.onboarding_pending
              ? '待验证'
              : account.onboarding_verified
                ? '待启用'
                : account.enabled_channel_count === 0 && account.channel_count
                  ? '全部暂停'
                  : null
        if (!status) return '—'
        return (
          <Button
            variant='link'
            className='h-auto p-0'
            onClick={() =>
              setActive(
                status === '待配置'
                  ? { name: 'configure', account }
                  : { name: 'detail', account }
              )
            }
          >
            <Badge variant='outline'>{status}</Badge>
          </Button>
        )
      },
    },
    {
      id: 'provider-observations',
      header: '上游额度',
      cell: ({ row: { original: account } }) => {
        const observations = account.accounting?.observations ?? []
        if (!observations.length) return '—'
        return (
          <Button
            type='button'
            variant='link'
            className='h-auto p-0 text-left'
            onClick={() => setActive({ name: 'detail', account })}
          >
            <span className='space-y-1'>
              {observations.slice(0, 2).map((sample) => (
                <span key={sample.channel_id} className='block'>
                  <span>
                    {sample.amount === null
                      ? '采集失败'
                      : `${sample.amount} ${sample.unit}`}
                  </span>
                  {sample.amount !== null &&
                    (sample.stale || sample.error_code) && (
                      <Badge className='ml-1' variant='outline'>
                        {sample.error_code ? '查询失败' : '已过期'}
                      </Badge>
                    )}
                  {sample.observed_at && (
                    <span className='block text-xs text-muted-foreground'>
                      {formatDateTime(sample.observed_at)}
                    </span>
                  )}
                </span>
              ))}
              {observations.length > 2 && (
                <span className='block text-xs'>
                  查看其余 {observations.length - 2} 个渠道
                </span>
              )}
            </span>
          </Button>
        )
      },
    },
    {
      id: 'receipt-tasks',
      header: '回执待处理',
      cell: ({ row: { original: account } }) => {
        const counts = account.accounting
        if (!counts) return '—'
        if (!counts.receipts_pending && !counts.receipts_review)
          return '无待处理'
        return (
          <Button
            type='button'
            variant='link'
            className='h-auto p-0'
            onClick={() => setActive({ name: 'detail', account })}
          >
            待匹配 {counts.receipts_pending} · 待复核 {counts.receipts_review}
          </Button>
        )
      },
    },
    {
      accessorKey: 'gateway_state',
      header: '账户状态',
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
          <span className='text-muted-foreground'>网关状态未知</span>
        ),
    },
    {
      accessorKey: 'syncStatus',
      header: '配置同步',
      cell: ({ row }) =>
        row.original.syncStatus === 'SYNCED' ? (
          <span className='text-muted-foreground'>正常</span>
        ) : (
          <SyncBadge row={row.original} />
        ),
    },
    {
      id: 'actions',
      cell: ({ row }) => {
        const open = (name: AccountAction) => () =>
          setActive({ name, account: row.original })
        return (
          <RowActions
            actions={[
              { label: '查看详情', onSelect: open('detail') },
              {
                label: '新建渠道',
                onSelect: () =>
                  setActive({ name: 'configure', account: row.original }),
              },
              { label: '编辑', onSelect: open('edit') },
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
      description='接入供应商渠道，查看可用资金和对账记录。'
      actions={
        <Button onClick={() => setActive({ name: 'create' })}>
          <Plus /> 接入上游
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
      {active?.name === 'create' && (
        <UpstreamAccountDialog
          onClose={close}
          onCreated={(account) => setActive({ name: 'configure', account })}
        />
      )}
      {active?.name === 'detail' && (
        <UpstreamAccountDetails
          account={active.account}
          onClose={close}
          onAddChannel={() =>
            setActive({ name: 'configure', account: active.account })
          }
          onVerifyChannel={(channel) =>
            setActive({ name: 'verify', account: active.account, channel })
          }
        />
      )}
      {active?.name === 'configure' && (
        <ChannelDialog
          account={active.account}
          channel={active.channel}
          onConfigured={(channel) =>
            setActive({ name: 'verify', account: active.account, channel })
          }
          onClose={() => setActive({ name: 'detail', account: active.account })}
        />
      )}
      {active?.name === 'verify' && (
        <VerifyChannelDialog
          channel={active.channel}
          onEdit={() => setActive({ ...active, name: 'configure' })}
          onClose={() => setActive({ name: 'detail', account: active.account })}
          onEnabled={() =>
            setActive({ name: 'detail', account: active.account })
          }
        />
      )}
      {active?.name === 'edit' && (
        <UpstreamAccountDialog account={active.account} onClose={close} />
      )}
      {active?.name === 'adjust' && (
        <UpstreamAdjustDialog account={active.account} onClose={close} />
      )}
    </PageLayout>
  )
}
