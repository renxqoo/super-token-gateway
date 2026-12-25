import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { billingApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { StatCard } from '@gateway/console-ui/display/stat-card'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { currencyBadgeLabel } from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { DataGrid } from '@gateway/console-ui/table'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@gateway/console-ui/ui/tabs'
import { Lock } from 'lucide-react'
import { type WalletGrant } from '@/api/billing'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { InvoicesPanel } from './invoices-panel'
import { RedeemPanel } from './redeem-panel'
import { ReferralsPanel } from './referrals-panel'
import { SubscriptionsPanel } from './subscriptions-panel'
import { TopUpPanel } from './topup-panel'
import { TransactionsPanel } from './transactions-panel'

export type BillingTab =
  | 'topup'
  | 'subscriptions'
  | 'invoices'
  | 'redeem'
  | 'referrals'
  | 'transactions'

export function BillingPage({
  activeTab = 'topup',
}: {
  activeTab?: BillingTab
}) {
  const workspace = useWorkspace()
  return (
    <BillingContent key={workspace.orgId ?? 'none'} activeTab={activeTab} />
  )
}

function BillingContent({ activeTab }: { activeTab: BillingTab }) {
  const workspace = useWorkspace()
  const { byCode } = useCurrencies()
  const navigate = useNavigate()
  const orgId = workspace.orgId

  const walletQuery = useQuery({
    queryKey: ['client-wallet', orgId],
    queryFn: () => billingApi.getWallet(orgId!),
    enabled: Boolean(orgId) && !workspace.isTeamMember,
  })

  const grantCols: ColumnDef<WalletGrant>[] = [
    {
      accessorKey: 'source',
      header: '来源',
      cell: ({ row }) => (
        <StatusBadge domain='grantSource' value={row.original.source} />
      ),
    },
    {
      accessorKey: 'remaining_atoms',
      header: '剩余可用',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.remaining_atoms}
          currency={row.original.currency}
          className='font-mono'
        />
      ),
    },
    {
      accessorKey: 'initial_atoms',
      header: '原始额度',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.initial_atoms}
          currency={row.original.currency}
          className='font-mono'
        />
      ),
    },
    {
      accessorKey: 'expires_at',
      header: '到期时间',
      cell: ({ row }) =>
        row.original.expires_at
          ? formatDateTime(row.original.expires_at)
          : '永不过期',
    },
    {
      accessorKey: 'reference_id',
      header: '参考号',
      cell: ({ row }) =>
        row.original.reference_id ? (
          <CopyableText
            value={row.original.reference_id}
            className='font-mono text-xs'
          />
        ) : (
          '—'
        ),
    },
  ]

  const effectiveTab: BillingTab =
    !workspace.isOrgAdmin &&
    (activeTab === 'invoices' || activeTab === 'transactions')
      ? 'topup'
      : activeTab

  if (workspace.isTeamMember) {
    return (
      <PageLayout
        title='账单与充值'
        description='组织钱包、充值订单、订阅套餐、发票与资金流水仅限组织所有者或管理员访问。'
      >
        <Alert>
          <Lock className='size-4' />
          <AlertTitle>无权查看组织财务信息</AlertTitle>
          <AlertDescription className='mt-2 flex flex-wrap items-center justify-between gap-2 text-xs'>
            <span>
              你当前是该组织的普通成员，可在总览或组织页面查看个人获分配的组织子配额，或切换至你的个人账户管理个人余额与充值。
            </span>
            <Button
              size='sm'
              variant='outline'
              onClick={() => void navigate({ to: '/' })}
            >
              返回总览
            </Button>
          </AlertDescription>
        </Alert>
      </PageLayout>
    )
  }

  return (
    <PageLayout
      title='账单与充值'
      description={
        <span className='inline-flex flex-wrap items-center gap-2'>
          <span>
            {workspace.isPersonal
              ? '管理账户钱包余额、在线充值、订阅套餐、发票导出、兑换码领取、邀请返利与资金流水。'
              : '管理组织钱包余额、在线充值、订阅套餐、发票导出、兑换码领取、邀请返利与资金流水。'}
          </span>
          <Badge variant='outline' className='font-mono text-xs'>
            {currencyBadgeLabel(workspace.currency, byCode)}
          </Badge>
        </span>
      }
    >
      <QueryContent query={walletQuery}>
        {(wallet) => (
          <>
            <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
              <StatCard
                label='总可用余额'
                value={
                  <Amount
                    atoms={wallet.available_atoms}
                    currency={wallet.currency}
                    splitMicroDecimals
                  />
                }
                hint={
                  <>
                    请求预扣中{' '}
                    <Amount
                      atoms={wallet.reserved_atoms}
                      currency={wallet.currency}
                    />
                  </>
                }
              />
              <StatCard
                label='现金余额'
                value={
                  <Amount
                    atoms={wallet.cash_atoms}
                    currency={wallet.currency}
                    splitMicroDecimals
                  />
                }
                hint={
                  wallet.frozen_debt ? (
                    <span className='text-[var(--status-danger)]'>
                      欠款冻结{' '}
                      <Amount
                        atoms={wallet.debt_atoms}
                        currency={wallet.currency}
                      />
                    </span>
                  ) : (
                    '实时可用现金'
                  )
                }
              />
              <StatCard
                label='有效赠金'
                value={
                  <Amount
                    atoms={wallet.grant_remaining_atoms}
                    currency={wallet.currency}
                    splitMicroDecimals
                  />
                }
                hint={`${wallet.grants.length} 笔有效赠金`}
              />
              <StatCard
                label='订阅剩余额度'
                value={
                  <Amount
                    atoms={wallet.subscription_remaining_atoms}
                    currency={wallet.currency}
                    splitMicroDecimals
                  />
                }
                hint='优先于赠金与现金扣费'
              />
            </div>

            {wallet.grants.length > 0 && (
              <SectionCard title='有效赠金批次（按到期优先消耗）'>
                <DataGrid
                  rows={wallet.grants}
                  columns={grantCols}
                  getRowId={(row) => row.id}
                  emptyText='暂无有效赠金'
                />
              </SectionCard>
            )}
          </>
        )}
      </QueryContent>

      {orgId && (
        <Tabs
          value={effectiveTab}
          onValueChange={(value) => {
            void navigate({
              to: '/billing',
              search: { tab: value as BillingTab },
              replace: true,
            })
          }}
          className='gap-4'
        >
          <TabsList className='flex-wrap'>
            <TabsTrigger value='topup'>余额充值与订单</TabsTrigger>
            <TabsTrigger value='subscriptions'>订阅套餐</TabsTrigger>
            {workspace.isOrgAdmin && (
              <TabsTrigger value='invoices'>发票与导出</TabsTrigger>
            )}
            <TabsTrigger value='redeem'>兑换码</TabsTrigger>
            <TabsTrigger value='referrals'>邀请返利</TabsTrigger>
            {workspace.isOrgAdmin && (
              <TabsTrigger value='transactions'>资金流水</TabsTrigger>
            )}
          </TabsList>

          <TabsContent value='topup'>
            <TopUpPanel
              orgId={orgId}
              canManageBilling={workspace.isOrgAdmin}
              onSwitchTab={(tab) => {
                void navigate({
                  to: '/billing',
                  search: { tab },
                  replace: true,
                })
              }}
            />
          </TabsContent>
          <TabsContent value='subscriptions'>
            <SubscriptionsPanel
              orgId={orgId}
              currency={workspace.currency}
              isPersonal={workspace.isPersonal}
              canManageBilling={workspace.isOrgAdmin}
            />
          </TabsContent>
          {workspace.isOrgAdmin && (
            <TabsContent value='invoices'>
              <InvoicesPanel orgId={orgId} />
            </TabsContent>
          )}
          <TabsContent value='redeem'>
            <RedeemPanel
              orgId={orgId}
              isPersonal={workspace.isPersonal}
              canManageBilling={workspace.isOrgAdmin}
            />
          </TabsContent>
          <TabsContent value='referrals'>
            <ReferralsPanel orgId={orgId} isPersonal={workspace.isPersonal} />
          </TabsContent>
          {workspace.isOrgAdmin && (
            <TabsContent value='transactions'>
              <TransactionsPanel orgId={orgId} />
            </TabsContent>
          )}
        </Tabs>
      )}
    </PageLayout>
  )
}
