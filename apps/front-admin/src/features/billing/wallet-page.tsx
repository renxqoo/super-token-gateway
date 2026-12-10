import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Link,
  getRouteApi,
  useNavigate,
  useSearch,
} from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { SERVICE_POINTS } from '@gateway/kernel'
import { type Wallet, type WalletLot } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { lotKindLabel } from '@/lib/money'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatCard } from '@/components/display/stat-card'
import { TagList } from '@/components/display/tag-list'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { optionLabel, walletPolicyOptions } from '@/features/shared/options'
import {
  AccountApiKeysTab,
  AccountCreditTab,
  AccountFlowsTab,
  AccountOverridesTab,
} from './account-detail-tabs'
import { AccountMemberAllocations } from './account-member-allocations'
import { walletRestrictions } from './freeze-reason'
import {
  CreditDialog,
  FreezeDialog,
  GrantDialog,
  ReconcileCreditDialog,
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
  reconcile: ReconcileCreditDialog,
}

type DialogName = keyof typeof dialogs

function lotColumns(currency: string): ColumnDef<WalletLot>[] {
  return [
    {
      accessorKey: 'kind',
      header: '类型',
      cell: ({ row }) => lotKindLabel(row.original.kind, currency),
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
    ...(currency === SERVICE_POINTS
      ? [
          {
            accessorKey: 'adjusted_atoms',
            header: '调减',
            cell: ({ row }) => <Amount atoms={row.original.adjusted_atoms} />,
          } satisfies ColumnDef<WalletLot>,
        ]
      : []),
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

function WalletActions({
  onOpen,
  prepaid,
  enterpriseManaged,
}: {
  onOpen: (name: DialogName) => void
  prepaid: boolean
  enterpriseManaged: boolean
}) {
  return (
    <div className='flex flex-wrap gap-2'>
      {!prepaid && <Button onClick={() => onOpen('topup')}>充值</Button>}
      <Button variant='outline' onClick={() => onOpen('grant')}>
        {prepaid ? '发放赠送积分' : '发放赠金'}
      </Button>
      <Button variant='outline' onClick={() => onOpen('adjust')}>
        调账
      </Button>
      {!prepaid && (
        <Button variant='outline' onClick={() => onOpen('credit')}>
          {enterpriseManaged ? '扣款顺序' : '信用策略'}
        </Button>
      )}
      <Button variant='outline' onClick={() => onOpen('freeze')}>
        冻结或解冻
      </Button>
    </div>
  )
}

function modeBadge(
  mode: Wallet['credit_limit_mode'],
  enterpriseManaged?: boolean
) {
  if (enterpriseManaged)
    return <Badge variant='outline'>企业账户（无授信）</Badge>
  if (mode === 'CUSTOM') return <Badge variant='secondary'>个人单独配置</Badge>
  if (mode === 'INHERIT') return <Badge variant='outline'>跟随平台默认</Badge>
  return null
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
  const restrictions = walletRestrictions(wallet)
  const { currency } = wallet
  const canConfigureCredit =
    !wallet.enterprise_managed && currency !== SERVICE_POINTS
  const hasSyncProblem =
    wallet.credit_sync_status === 'CONFLICT' ||
    wallet.credit_sync_status === 'FAILED'

  return (
    <>
      <WalletActions
        onOpen={setActive}
        prepaid={currency === SERVICE_POINTS}
        enterpriseManaged={Boolean(wallet.enterprise_managed)}
      />
      {!wallet.synced && (
        <Alert>
          <AlertTitle>该账户尚未同步到网关</AlertTitle>
          <AlertDescription>
            当前显示的是默认值，不代表实际余额。
          </AlertDescription>
        </Alert>
      )}
      {hasSyncProblem && (
        <Alert variant='destructive'>
          <AlertTitle>
            {wallet.credit_sync_status === 'CONFLICT'
              ? '信用策略存在同步冲突'
              : '信用策略同步失败'}
          </AlertTitle>
          <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
            <span>
              {wallet.credit_sync_error ??
                '网关中的信用策略与控制台记录不一致，请手工对账处理。'}
            </span>
            <Button
              size='sm'
              variant='outline'
              onClick={() => setActive('reconcile')}
            >
              立即对账处理
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {restrictions.length > 0 && (
        <Alert variant='destructive'>
          <AlertTitle>钱包使用受限</AlertTitle>
          <AlertDescription>{restrictions.join('；')}</AlertDescription>
        </Alert>
      )}
      <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
        <StatCard
          label={wallet.enterprise_managed ? '企业总可用余额' : '可用余额'}
          value={
            <Amount
              atoms={
                wallet.enterprise_managed
                  ? (wallet.enterprise_total_available_atoms ??
                    wallet.available_atoms)
                  : wallet.available_atoms
              }
              currency={currency}
            />
          }
        />
        {wallet.enterprise_managed && wallet.assignable_atoms !== undefined ? (
          <>
            <StatCard
              label='企业未分配池'
              value={
                <Amount atoms={wallet.assignable_atoms} currency={currency} />
              }
            />
            <StatCard
              label='成员已分配可用'
              value={
                <Amount
                  atoms={wallet.member_available_atoms ?? '0'}
                  currency={currency}
                />
              }
            />
            <StatCard
              label='成员累计已用'
              value={
                <Amount
                  atoms={wallet.member_spent_atoms ?? wallet.spent_atoms}
                  currency={currency}
                />
              }
            />
          </>
        ) : (
          <>
            <StatCard
              label='预占金额'
              value={
                <Amount atoms={wallet.reserved_atoms} currency={currency} />
              }
            />
            <StatCard
              label='欠款'
              value={<Amount atoms={wallet.debt_atoms} currency={currency} />}
            />
            <StatCard
              label='信用额度'
              value={
                <span className='inline-flex flex-wrap items-center gap-2'>
                  <Amount
                    atoms={wallet.credit_limit_atoms}
                    currency={currency}
                  />
                  {modeBadge(
                    wallet.credit_limit_mode,
                    wallet.enterprise_managed
                  )}
                </span>
              }
            />
          </>
        )}
      </div>
      <SectionCard title='钱包信息'>
        <DetailList
          items={[
            { label: '账户 ID', value: <CopyableText value={accountId} /> },
            {
              label: '扣款顺序',
              value: (
                <span className='inline-flex flex-wrap items-center gap-2'>
                  {optionLabel(walletPolicyOptions, wallet.policy)}
                  {modeBadge(wallet.wallet_policy_mode)}
                </span>
              ),
            },
            ...(canConfigureCredit &&
            wallet.platform_default_credit_limit_atoms !== undefined
              ? [
                  {
                    label: `${currency} 平台默认额度`,
                    value: (
                      <Amount
                        atoms={wallet.platform_default_credit_limit_atoms}
                        currency={currency}
                      />
                    ),
                  },
                ]
              : []),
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
            ...(canConfigureCredit
              ? [
                  {
                    label: '已预占信用额度',
                    value: (
                      <Amount
                        atoms={wallet.credit_reserved_atoms}
                        currency={currency}
                      />
                    ),
                  },
                  {
                    label: '信用策略版本',
                    value: wallet.credit_policy_version,
                  },
                ]
              : []),
          ]}
        />
      </SectionCard>
      <SectionCard
        title={
          wallet.enterprise_managed
            ? currency === SERVICE_POINTS
              ? '企业积分批次（付费积分与赠送积分）'
              : '企业资金批次（充值与赠金）'
            : '额度批次'
        }
        description={
          wallet.enterprise_managed
            ? currency === SERVICE_POINTS
              ? '仅展示企业主资金池的付费积分与赠送积分批次；成员子额度请切换至「成员额度分配」标签页查阅。'
              : '仅展示企业主资金池的现金充值与赠金批次；成员子额度请切换至「成员额度分配」标签页查阅。'
            : undefined
        }
      >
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

const baseAccountTabs = ['wallet', 'flows', 'api-keys', 'overrides']

export function WalletPage() {
  const { accountId } = route.useParams()
  const search = useSearch({ strict: false }) as { tab?: string }
  const navigate = useNavigate()
  const accountLookup = useQuery({
    queryKey: ['billing-account-lookup', accountId],
    queryFn: async () => {
      const res = await financeApi.listBillingAccounts({
        limit: 5,
        offset: 0,
        search: accountId,
      })
      return res.items.find((item) => item.id === accountId) ?? null
    },
    staleTime: 60_000,
  })
  const account = accountLookup.data ?? undefined
  const query = useQuery({
    queryKey: ['wallet', accountId],
    queryFn: () => financeApi.getWallet(accountId),
  })

  return (
    <PageLayout
      title={account ? `${account.name} 的钱包` : '钱包详情'}
      description='查看余额和额度批次，并在同一上下文中查阅消费流水、API Key 与专属定价。'
      actions={
        <Button variant='outline' asChild>
          <Link to='/billing-accounts'>返回账户列表</Link>
        </Button>
      }
    >
      <QueryContent query={query}>
        {(wallet) => {
          const canConfigureCredit =
            !wallet.enterprise_managed && wallet.currency !== SERVICE_POINTS
          const validTabs = [
            ...baseAccountTabs,
            ...(wallet.enterprise_managed ? ['allocations'] : []),
            ...(canConfigureCredit ? ['credit'] : []),
          ]
          const activeTab =
            typeof search.tab === 'string' && validTabs.includes(search.tab)
              ? search.tab
              : 'wallet'
          return (
            <Tabs
              value={activeTab}
              onValueChange={(next) =>
                void navigate({
                  to: '.',
                  search: (next === 'wallet' ? {} : { tab: next }) as never,
                })
              }
              className='gap-5'
            >
              <TabsList aria-label='计费账户详情视图' className='flex-wrap'>
                <TabsTrigger value='wallet'>钱包与额度批次</TabsTrigger>
                {wallet.enterprise_managed && (
                  <TabsTrigger value='allocations'>成员额度分配</TabsTrigger>
                )}
                <TabsTrigger value='flows'>消费与资金流水</TabsTrigger>
                <TabsTrigger value='api-keys'>API Key</TabsTrigger>
                <TabsTrigger value='overrides'>专属定价</TabsTrigger>
                {canConfigureCredit && (
                  <TabsTrigger value='credit'>信用策略</TabsTrigger>
                )}
              </TabsList>
              <TabsContent value='wallet' className='space-y-6'>
                <WalletContent
                  key={accountId}
                  accountId={accountId}
                  wallet={wallet}
                />
              </TabsContent>
              {wallet.enterprise_managed && (
                <TabsContent value='allocations'>
                  <AccountMemberAllocations
                    key={accountId}
                    accountId={accountId}
                  />
                </TabsContent>
              )}
              <TabsContent value='flows'>
                <AccountFlowsTab key={accountId} accountId={accountId} />
              </TabsContent>
              <TabsContent value='api-keys'>
                <AccountApiKeysTab key={accountId} accountId={accountId} />
              </TabsContent>
              <TabsContent value='overrides'>
                <AccountOverridesTab key={accountId} accountId={accountId} />
              </TabsContent>
              {canConfigureCredit && (
                <TabsContent value='credit'>
                  <AccountCreditTab
                    key={accountId}
                    accountId={accountId}
                    wallet={wallet}
                  />
                </TabsContent>
              )}
            </Tabs>
          )
        }}
      </QueryContent>
    </PageLayout>
  )
}
