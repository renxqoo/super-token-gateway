import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { type Wallet, type WalletLot } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatCard } from '@/components/display/stat-card'
import { TagList } from '@/components/display/tag-list'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { useBillingAccounts } from '@/features/shared/entity-options'
import { optionLabel, walletPolicyOptions } from '@/features/shared/options'
import {
  CreditDialog,
  FreezeDialog,
  GrantDialog,
  TopUpDialog,
  WalletAdjustDialog,
} from './wallet-dialogs'

const route = getRouteApi('/_authenticated/billing-accounts/$accountId')

const dialogs = {
  topup: TopUpDialog,
  grant: GrantDialog,
  adjust: WalletAdjustDialog,
  freeze: FreezeDialog,
  credit: CreditDialog,
}

type DialogName = keyof typeof dialogs

function lotColumns(currency: string): ColumnDef<WalletLot>[] {
  return [
    {
      accessorKey: 'kind',
      header: '类型',
      cell: ({ row }) =>
        ({ CASH: '现金', GRANT: '赠金' })[row.original.kind] ??
        row.original.kind,
    },
    {
      accessorKey: 'available_atoms',
      header: '可用',
      cell: ({ row }) => (
        <Amount atoms={row.original.available_atoms} currency={currency} />
      ),
    },
    {
      accessorKey: 'issued_atoms',
      header: '发放',
      cell: ({ row }) => <Amount atoms={row.original.issued_atoms} />,
    },
    {
      accessorKey: 'reserved_atoms',
      header: '预占',
      cell: ({ row }) => <Amount atoms={row.original.reserved_atoms} />,
    },
    {
      accessorKey: 'spent_atoms',
      header: '已用',
      cell: ({ row }) => <Amount atoms={row.original.spent_atoms} />,
    },
    { accessorKey: 'priority', header: '优先级' },
    {
      accessorKey: 'models',
      header: '可用模型',
      cell: ({ row }) => (
        <TagList values={row.original.models} emptyText='不限' />
      ),
    },
    {
      accessorKey: 'operations',
      header: '可用操作',
      cell: ({ row }) => (
        <TagList values={row.original.operations} emptyText='不限' />
      ),
    },
    {
      accessorKey: 'expires_at',
      header: '过期时间',
      cell: ({ row }) =>
        row.original.expires_at
          ? formatDateTime(row.original.expires_at)
          : '永不过期',
    },
    {
      accessorKey: 'external_ref',
      header: '外部参考号',
      cell: ({ row }) => <CopyableText value={row.original.external_ref} />,
    },
  ]
}

function WalletActions({ onOpen }: { onOpen: (name: DialogName) => void }) {
  return (
    <div className='flex flex-wrap gap-2'>
      <Button onClick={() => onOpen('topup')}>充值</Button>
      <Button variant='outline' onClick={() => onOpen('grant')}>
        发放赠金
      </Button>
      <Button variant='outline' onClick={() => onOpen('adjust')}>
        调账
      </Button>
      <Button variant='outline' onClick={() => onOpen('credit')}>
        信用策略
      </Button>
      <Button variant='outline' onClick={() => onOpen('freeze')}>
        冻结或解冻
      </Button>
    </div>
  )
}

function WalletContent({
  accountId,
  wallet,
}: {
  accountId: string
  wallet: Wallet
}) {
  const [active, setActive] = useState<DialogName | null>(null)
  const ActiveDialog = active && dialogs[active]
  const frozen =
    wallet.manual_frozen || wallet.evidence_disputed || wallet.freeze_reason
  const { currency } = wallet

  return (
    <>
      <WalletActions onOpen={setActive} />
      {!wallet.synced && (
        <Alert>
          <AlertTitle>该账户尚未同步到网关</AlertTitle>
          <AlertDescription>
            当前显示的是默认值，不代表实际余额。
          </AlertDescription>
        </Alert>
      )}
      {frozen && (
        <Alert variant='destructive'>
          <AlertTitle>钱包使用受限</AlertTitle>
          <AlertDescription>
            {[
              wallet.manual_frozen && '已人工冻结',
              wallet.evidence_disputed && '存在争议',
              wallet.freeze_reason,
            ]
              .filter(Boolean)
              .join('；')}
          </AlertDescription>
        </Alert>
      )}
      <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
        <StatCard
          label='可用余额'
          value={<Amount atoms={wallet.available_atoms} currency={currency} />}
        />
        <StatCard
          label='预占金额'
          value={<Amount atoms={wallet.reserved_atoms} currency={currency} />}
        />
        <StatCard
          label='欠款'
          value={<Amount atoms={wallet.debt_atoms} currency={currency} />}
        />
        <StatCard
          label='信用额度'
          value={
            <Amount atoms={wallet.credit_limit_atoms} currency={currency} />
          }
        />
      </div>
      <SectionCard title='钱包信息'>
        <DetailList
          items={[
            { label: '账户 ID', value: <CopyableText value={accountId} /> },
            {
              label: '扣款顺序',
              value: optionLabel(walletPolicyOptions, wallet.policy),
            },
            {
              label: '累计已用',
              value: <Amount atoms={wallet.spent_atoms} currency={currency} />,
            },
            {
              label: '累计过期',
              value: (
                <Amount atoms={wallet.expired_atoms} currency={currency} />
              ),
            },
            {
              label: '已预占信用额度',
              value: (
                <Amount
                  atoms={wallet.credit_reserved_atoms}
                  currency={currency}
                />
              ),
            },
            { label: '信用策略版本', value: wallet.credit_policy_version },
          ]}
        />
      </SectionCard>
      <SectionCard title='额度批次'>
        <DataGrid
          rows={wallet.lots ?? []}
          columns={lotColumns(currency)}
          getRowId={(lot) => lot.id}
          emptyText='暂无额度批次'
        />
      </SectionCard>
      {ActiveDialog && (
        <ActiveDialog
          accountId={accountId}
          wallet={wallet}
          onClose={() => setActive(null)}
        />
      )}
    </>
  )
}

export function WalletPage() {
  const { accountId } = route.useParams()
  const account = useBillingAccounts().rows.find(({ id }) => id === accountId)
  const query = useQuery({
    queryKey: ['wallet', accountId],
    queryFn: () => financeApi.getWallet(accountId),
  })

  return (
    <PageLayout
      title={account ? `${account.name} 的钱包` : '钱包详情'}
      description='查看余额和额度批次，并处理充值、赠金、调账、冻结和信用策略。'
      actions={
        <>
          <Button variant='outline' asChild>
            <Link to='/billing-accounts'>返回账户列表</Link>
          </Button>
          <Button variant='outline' asChild>
            <Link to='/transactions' search={{ billing_account_id: accountId }}>
              资金流水
            </Link>
          </Button>
        </>
      }
    >
      <QueryContent query={query}>
        {(wallet) => (
          <WalletContent
            key={accountId}
            accountId={accountId}
            wallet={wallet}
          />
        )}
      </QueryContent>
    </PageLayout>
  )
}
