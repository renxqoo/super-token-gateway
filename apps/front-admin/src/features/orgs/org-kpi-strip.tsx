import { Amount } from '@gateway/console-ui/display/amount'
import { type CurrencyRegistry } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { Badge } from '@gateway/console-ui/ui/badge'
import {
  type AdminOrgBudgetSummary,
  type AdminOrgDetailResponse,
} from '@/api/orgs'
import { formatBudgetAvailableBreakdown } from './org-balance-helpers'

type OrgKpiStripProps = {
  isTeam: boolean
  organization: AdminOrgDetailResponse['organization']
  budgetSummary: AdminOrgBudgetSummary
  memberCounts: AdminOrgDetailResponse['member_counts']
  activeApiKeyCount?: number
  orgLevelApiKeyCount?: number
  usage30d?: AdminOrgDetailResponse['usage_30d']
  registry: CurrencyRegistry
}

export function OrgKpiStrip({
  isTeam,
  organization,
  budgetSummary,
  memberCounts,
  activeApiKeyCount,
  orgLevelApiKeyCount,
  usage30d,
  registry,
}: OrgKpiStripProps) {
  return (
    <div className='grid grid-cols-1 items-stretch gap-3.5 sm:grid-cols-3'>
      <div className='token-well flex flex-col justify-between gap-2 p-4'>
        <div className='text-[12px] font-medium text-[var(--text-muted)]'>
          {isTeam ? '组织可用余额' : '账户可用余额'}
        </div>
        <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
          <Amount
            atoms={budgetSummary.wallet_available_atoms}
            currency={budgetSummary.currency}
            registry={registry}
          />
        </div>
        <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
          {formatBudgetAvailableBreakdown(budgetSummary, registry)}
        </div>
      </div>

      {isTeam ? (
        <>
          <div className='token-well flex flex-col justify-between gap-2 p-4'>
            <div className='text-[12px] font-medium text-[var(--text-muted)]'>
              成员总计 / 已暂停
            </div>
            <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
              {memberCounts.total} / {memberCounts.suspended}
            </div>
            <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
              有效配额 {budgetSummary.active_allocation_count} 人
              {activeApiKeyCount !== undefined
                ? ` · 活跃密钥 ${activeApiKeyCount} 个`
                : ''}
              {(orgLevelApiKeyCount ?? 0) > 0
                ? `（含组织级 ${orgLevelApiKeyCount} 个）`
                : ''}
            </div>
          </div>

          <div
            className={cn(
              'flex flex-col justify-between gap-2 rounded-xl border p-4',
              budgetSummary.overallocated
                ? 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)]'
            )}
          >
            <div className='flex items-center justify-between gap-2'>
              <span
                className={cn(
                  'text-[12px] font-medium',
                  budgetSummary.overallocated
                    ? 'text-[var(--status-warning)]'
                    : 'text-[var(--text-muted)]'
                )}
              >
                已分配成员额度
              </span>
              {budgetSummary.overallocated && (
                <Badge variant='warning' className='px-1.5 py-0 text-[11px]'>
                  超配预警
                </Badge>
              )}
            </div>
            <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
              <Amount
                atoms={budgetSummary.total_allocated_atoms}
                currency={budgetSummary.currency}
                registry={registry}
              />
            </div>
            <div
              className={cn(
                'text-[11.5px]',
                budgetSummary.overallocated
                  ? 'text-[var(--status-warning)]'
                  : 'text-[var(--text-muted)]'
              )}
            >
              {budgetSummary.overallocated
                ? '剩余配额总和超出可用余额'
                : '预算余额充足'}
            </div>
          </div>
        </>
      ) : (
        <>
          <div className='token-well flex flex-col justify-between gap-2 p-4'>
            <div className='text-[12px] font-medium text-[var(--text-muted)]'>
              活跃 API Key
            </div>
            <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
              {activeApiKeyCount ?? 0} 个
            </div>
            <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
              最大并发 {organization.max_concurrency}
            </div>
          </div>

          <div className='token-well flex flex-col justify-between gap-2 p-4'>
            <div className='text-[12px] font-medium text-[var(--text-muted)]'>
              近 30 天净消费
            </div>
            <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
              <Amount
                atoms={usage30d?.net_cost_atoms ?? '0'}
                currency={budgetSummary.currency}
                registry={registry}
              />
            </div>
            <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
              {Number(usage30d?.request_count ?? '0').toLocaleString()} 次请求
            </div>
          </div>
        </>
      )}
    </div>
  )
}
