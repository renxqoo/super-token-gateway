import { type UseQueryResult } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Amount } from '@gateway/console-ui/display/amount'
import { StatCard } from '@gateway/console-ui/display/stat-card'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Building2 } from 'lucide-react'
import { type ClientWallet } from '@/api/billing'
import { type MemberAllocationSummary, type OrgListItem } from '@/api/orgs'

export function OverviewBalanceCards({
  isTeamMember,
  isPersonal,
  myAllocation,
  walletQuery,
  enterpriseQuotaOrgs,
  onSelectOrg,
}: {
  isTeamMember: boolean
  isPersonal: boolean
  myAllocation: MemberAllocationSummary | null | undefined
  walletQuery: UseQueryResult<ClientWallet>
  enterpriseQuotaOrgs: OrgListItem[]
  onSelectOrg: (orgId: string) => void
}) {
  return (
    <>
      {isTeamMember ? (
        <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
          <StatCard
            label='组织分配总额度'
            value={
              myAllocation ? (
                <Amount
                  atoms={myAllocation.allocated_atoms}
                  currency={myAllocation.currency}
                />
              ) : (
                '未分配'
              )
            }
            hint='由组织管理员分配给您的消费上限，按实际调用从组织账户扣减'
          />
          <StatCard
            label='已使用组织配额'
            value={
              myAllocation ? (
                <Amount
                  atoms={myAllocation.spent_atoms}
                  currency={myAllocation.currency}
                />
              ) : (
                '0'
              )
            }
            hint='仅统计您在当前组织下的个人调用'
          />
          <StatCard
            label='剩余可用配额'
            value={
              myAllocation ? (
                BigInt(myAllocation.overspent_atoms ?? '0') > 0n ||
                BigInt(myAllocation.spent_atoms) >
                  BigInt(myAllocation.allocated_atoms) ? (
                  <Badge variant='destructive' className='font-mono text-xs'>
                    已超支 +
                    <Amount
                      atoms={
                        myAllocation.overspent_atoms ??
                        (
                          BigInt(myAllocation.spent_atoms) -
                          BigInt(myAllocation.allocated_atoms)
                        ).toString()
                      }
                      currency={myAllocation.currency}
                    />
                  </Badge>
                ) : (
                  <Amount
                    atoms={myAllocation.remaining_atoms}
                    currency={myAllocation.currency}
                  />
                )
              ) : (
                '0'
              )
            }
            hint={
              myAllocation ? (
                <Link to='/keys' className='underline underline-offset-4'>
                  前往创建绑定配额的 API Key
                </Link>
              ) : (
                '请联系组织管理员为您分配额度'
              )
            }
          />
          <StatCard
            label='配额有效期'
            value={
              myAllocation?.expires_at
                ? formatDateTime(myAllocation.expires_at)
                : myAllocation
                  ? '长期有效'
                  : '—'
            }
            hint='到期或被撤销后组织 Key 将自动停止扣费，不影响个人账户'
          />
        </div>
      ) : (
        <QueryContent query={walletQuery}>
          {(wallet) => (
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
                  BigInt(wallet.reserved_atoms) > 0n ? (
                    <>
                      请求预扣中{' '}
                      <Amount
                        atoms={wallet.reserved_atoms}
                        currency={wallet.currency}
                      />
                    </>
                  ) : (
                    <Link
                      to='/billing'
                      search={{ tab: 'topup' }}
                      className='underline underline-offset-4'
                    >
                      立即充值
                    </Link>
                  )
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
                    <span className='font-medium text-[var(--status-danger)]'>
                      欠款冻结中（需补足{' '}
                      <Amount
                        atoms={wallet.debt_atoms}
                        currency={wallet.currency}
                      />
                      ）
                    </span>
                  ) : (
                    '实时可用现金，永不过期'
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
                hint={
                  wallet.grants.length > 0
                    ? `${wallet.grants.length} 笔有效赠金批次`
                    : '支持兑换码与邀请返利入账'
                }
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
                hint={
                  <Link
                    to='/billing'
                    search={{ tab: 'subscriptions' }}
                    className='underline underline-offset-4'
                  >
                    管理订阅套餐
                  </Link>
                }
              />
            </div>
          )}
        </QueryContent>
      )}

      {isPersonal && enterpriseQuotaOrgs.length > 0 && (
        <SectionCard
          title='我加入的组织配额'
          description='以下组织已为您分配专属调用配额。切换至对应组织后创建的 API Key 将直接消耗组织配额，与个人账户余额完全隔离。'
        >
          <div className='grid gap-3 md:grid-cols-2'>
            {enterpriseQuotaOrgs.map((ent) => {
              const alloc = ent.my_allocation!
              return (
                <div
                  key={ent.id}
                  className='flex flex-wrap items-center justify-between gap-3 rounded-md border p-3'
                >
                  <div className='min-w-0 space-y-1'>
                    <div className='flex items-center gap-2 font-medium'>
                      <Building2 className='size-4 text-primary' />
                      <span className='truncate'>{ent.name}</span>
                      <Badge
                        variant='outline'
                        className='font-mono text-[10px]'
                      >
                        {alloc.currency}
                      </Badge>
                    </div>
                    <div className='text-xs text-muted-foreground'>
                      剩余{' '}
                      <Amount
                        atoms={alloc.remaining_atoms}
                        currency={alloc.currency}
                        className='font-mono font-medium text-foreground'
                      />{' '}
                      / 总额{' '}
                      <Amount
                        atoms={alloc.allocated_atoms}
                        currency={alloc.currency}
                        className='font-mono'
                      />
                      {alloc.expires_at
                        ? ` · 到期 ${formatDateTime(alloc.expires_at)}`
                        : ''}
                    </div>
                  </div>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    onClick={() => onSelectOrg(ent.id)}
                  >
                    切换并使用
                  </Button>
                </div>
              )
            })}
          </div>
        </SectionCard>
      )}
    </>
  )
}
