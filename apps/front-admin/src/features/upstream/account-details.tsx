import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { upstreamApi } from '@/api'
import { fetchAll } from '@/api/pagination'
import {
  type Channel,
  type UpstreamAccount,
  type UpstreamBalance,
} from '@/api/upstream'
import { formatDateTime } from '@/lib/datetime'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { ErrorAlert } from '@/components/display/error-alert'
import { StatusBadge } from '@/components/display/status-badge'
import { SyncBadge } from '@/components/display/sync-badge'
import { QueryContent } from '@/components/page/query-content'
import { CurrencySelect } from '@/features/shared/currency-select'
import { UpstreamRechargeDialog } from './account-dialogs'
import { AccountingConnections } from './accounting-connections'
import {
  availableUpstreamAtoms,
  sortUpstreamBalances,
} from './upstream-balance-utils'

function CurrencyBalanceCard({ balance }: { balance: UpstreamBalance }) {
  const { currency, balance_atoms, reserved_atoms, spent_atoms } = balance
  return (
    <div className='space-y-2 rounded-md border p-3'>
      <Badge variant='outline' className='font-mono'>
        {currency}
      </Badge>
      <DetailList
        items={[
          {
            label: '本地可用',
            value: (
              <Amount
                atoms={availableUpstreamAtoms(balance)}
                currency={currency}
              />
            ),
          },
          {
            label: '账面余额',
            value: <Amount atoms={balance_atoms} currency={currency} />,
          },
          {
            label: '预占',
            value: <Amount atoms={reserved_atoms} currency={currency} />,
          },
          {
            label: '累计已结算',
            value: <Amount atoms={spent_atoms} currency={currency} />,
          },
        ]}
      />
    </div>
  )
}

function LocalBalances({ account }: { account: UpstreamAccount }) {
  const [recharging, setRecharging] = useState(false)
  const [lookupCurrency, setLookupCurrency] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const balances = useQuery({
    queryKey: ['upstream-balances', account.id],
    queryFn: () => upstreamApi.listBalances(account.id),
  })
  const lookup = useQuery({
    queryKey: ['upstream-balance', account.id, lookupCurrency],
    queryFn: () => upstreamApi.getBalance(account.id, lookupCurrency!),
    enabled: lookupCurrency !== null,
  })

  return (
    <section aria-labelledby='upstream-local-funds' className='space-y-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h3 id='upstream-local-funds' className='text-sm font-semibold'>
          本地资金 · 全部已入账币种
        </h3>
        <Button size='sm' variant='outline' onClick={() => setRecharging(true)}>
          登记充值
        </Button>
      </div>
      <QueryContent query={balances}>
        {({ items }) =>
          items.length ? (
            <div className='grid gap-3 sm:grid-cols-2'>
              {sortUpstreamBalances(items).map((item) => (
                <CurrencyBalanceCard key={item.currency} balance={item} />
              ))}
            </div>
          ) : (
            <p className='text-sm text-muted-foreground'>暂无已入账币种。</p>
          )
        }
      </QueryContent>
      <form
        className='flex items-end gap-2'
        onSubmit={(event) => {
          event.preventDefault()
          if (draft === lookupCurrency) void lookup.refetch()
          else if (draft) setLookupCurrency(draft)
        }}
      >
        <div className='grid flex-1 gap-2'>
          <Label htmlFor='balance-currency'>查询其他币种</Label>
          <CurrencySelect
            id='balance-currency'
            value={draft}
            onValueChange={setDraft}
            existingCodes={(balances.data?.items ?? account.balances)?.map(
              (balance) => balance.currency
            )}
          />
        </div>
        <Button type='submit' variant='outline' disabled={!draft}>
          查询
        </Button>
      </form>
      {lookupCurrency && (
        <QueryContent query={lookup}>
          {(balance) => <CurrencyBalanceCard balance={balance} />}
        </QueryContent>
      )}
      {recharging && (
        <UpstreamRechargeDialog
          account={{
            ...account,
            balances: balances.data?.items ?? account.balances,
          }}
          onClose={() => setRecharging(false)}
        />
      )}
    </section>
  )
}

function ProviderBalance({
  accountId,
  channels,
  observations,
}: {
  accountId: string
  channels: Pick<Channel, 'id' | 'name' | 'syncedRevision'>[]
  observations: NonNullable<UpstreamAccount['accounting']>['observations']
}) {
  const [selectedId, setSelectedId] = useState('')
  const channel =
    channels.find((item) => item.id === selectedId) ??
    (channels.length === 1 ? channels[0] : undefined)
  const channelId = channel?.id ?? ''
  const balance = useQuery({
    queryKey: [
      'provider-balance',
      accountId,
      channelId,
      channel?.syncedRevision,
    ],
    queryFn: ({ signal }) =>
      upstreamApi.getProviderBalance(accountId, channelId, signal),
    enabled: false,
    retry: false,
  })
  const prior = observations.find((item) => item.channel_id === channelId)
  const reading = balance.data ?? prior
  return (
    <>
      <div className='flex flex-wrap items-end gap-2'>
        <div className='grid min-w-52 flex-1 gap-2'>
          <Label htmlFor='provider-balance-channel'>额度查询渠道</Label>
          <Select value={channelId} onValueChange={setSelectedId}>
            <SelectTrigger id='provider-balance-channel'>
              <SelectValue placeholder='选择渠道' />
            </SelectTrigger>
            <SelectContent>
              {channels.map((channel) => (
                <SelectItem key={channel.id} value={channel.id}>
                  {channel.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button
          variant='outline'
          disabled={!channelId || balance.isFetching}
          onClick={() => void balance.refetch()}
        >
          {balance.isFetching ? '查询中…' : '查询上游额度'}
        </Button>
      </div>
      {reading && (
        <div className='space-y-1' aria-live='polite'>
          <p className='text-lg font-semibold tabular-nums'>
            {reading.amount !== null
              ? `${reading.amount} ${reading.unit}`
              : '采集失败'}
          </p>
          <p className='text-xs text-muted-foreground'>
            {balance.isError || (!balance.data && prior?.error_code)
              ? '上次成功采集'
              : '采集时间'}{' '}
            {reading.observed_at ? formatDateTime(reading.observed_at) : '暂无'}
            {!balance.data && prior?.stale && prior.observed_at && ' · 已过期'}
          </p>
        </div>
      )}
      {balance.isError && <ErrorAlert error={balance.error} />}
    </>
  )
}

function ChannelOverview({
  account,
  onAddChannel,
  onVerifyChannel,
}: {
  account: UpstreamAccount
  onAddChannel: () => void
  onVerifyChannel: (channel: Channel) => void
}) {
  const channels = useQuery({
    queryKey: ['channels', 'upstream-account', account.id],
    queryFn: () =>
      fetchAll(
        (page) => upstreamApi.listChannels({ ...page, account_id: account.id }),
        Infinity
      ),
  })
  const accounting = useQuery({
    queryKey: ['upstream-account-accounting', account.id],
    queryFn: () => upstreamApi.listAccountingConnections(account.id),
  })
  const balanceChannels = channels.data?.filter((channel) =>
    accounting.data?.items.some(
      (connection) =>
        connection.active &&
        connection.balance &&
        connection.channel_id === channel.id
    )
  )

  return (
    <>
      <section className='space-y-3'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h3 className='text-sm font-semibold'>渠道</h3>
          <Button size='sm' onClick={onAddChannel}>
            新建渠道
          </Button>
        </div>
        <QueryContent query={channels}>
          {(items) =>
            items.length ? (
              <p className='text-sm'>
                已启用{' '}
                {items.filter((channel) => channel.state === 'ACTIVE').length} /
                共 {items.length} 个渠道
              </p>
            ) : (
              <p className='text-sm text-muted-foreground'>尚未绑定渠道。</p>
            )
          }
        </QueryContent>
        {channels.data
          ?.filter((channel) => channel.state !== 'ACTIVE')
          .map((channel) => (
            <div
              key={channel.id}
              className='flex flex-wrap items-center justify-between gap-2 rounded-md border p-2'
            >
              <span className='text-sm'>{channel.name}</span>
              <Button
                size='sm'
                variant='outline'
                onClick={() => onVerifyChannel(channel)}
              >
                {channel.state === 'PAUSED' ? '测试并恢复' : '继续接入'}
              </Button>
            </div>
          ))}
        <Button variant='outline' size='sm' asChild>
          <Link to='/channels' search={{ account_id: account.id }}>
            查看渠道与连接测试
          </Link>
        </Button>
      </section>
      <section className='space-y-3 border-t pt-4'>
        <h3 className='text-sm font-semibold'>上游余额或额度</h3>
        {balanceChannels?.length ? (
          <ProviderBalance
            accountId={account.id}
            channels={balanceChannels}
            observations={account.accounting?.observations ?? []}
          />
        ) : accounting.isSuccess && channels.isSuccess ? (
          <p className='text-sm text-muted-foreground'>未接入上游余额查询。</p>
        ) : null}
      </section>
      <section className='space-y-3 border-t pt-4'>
        <h3 className='text-sm font-semibold'>账务连接</h3>
        <QueryContent query={accounting}>
          {({ items }) => (
            <AccountingConnections
              accountId={account.id}
              channels={channels.data ?? []}
              connections={items}
            />
          )}
        </QueryContent>
      </section>
    </>
  )
}

export function UpstreamAccountDetails({
  account,
  onClose,
  onAddChannel,
  onVerifyChannel,
}: {
  account: UpstreamAccount
  onClose: () => void
  onAddChannel: () => void
  onVerifyChannel: (channel: Channel) => void
}) {
  return (
    <DetailSheet
      open
      onClose={onClose}
      title='上游账户详情'
      description={account.name}
    >
      <ChannelOverview
        account={account}
        onAddChannel={onAddChannel}
        onVerifyChannel={onVerifyChannel}
      />
      <LocalBalances account={account} />
      <section className='space-y-3 border-t pt-4'>
        <h3 className='text-sm font-semibold'>对账与账单</h3>
        <div className='flex flex-wrap gap-2'>
          <Button variant='outline' size='sm' asChild>
            <Link
              to='/finance/reconciliation'
              search={{ account_id: account.id }}
            >
              待处理异常
            </Link>
          </Button>
          <Button variant='outline' size='sm' asChild>
            <Link
              to='/finance/reconciliation'
              search={{ tab: 'supplier-statements', account_id: account.id }}
            >
              供应商对账单
            </Link>
          </Button>
        </div>
      </section>
      <section aria-label='账户配置' className='border-t pt-4'>
        <DetailList
          items={[
            { label: '账户 ID', value: <CopyableText value={account.id} /> },
            {
              label: '控制台状态',
              value: (
                <StatusBadge
                  domain='upstream'
                  value={account.console_state ?? account.state}
                />
              ),
            },
            { label: '配置同步', value: <SyncBadge row={account} /> },
          ]}
        />
      </section>
    </DetailSheet>
  )
}
