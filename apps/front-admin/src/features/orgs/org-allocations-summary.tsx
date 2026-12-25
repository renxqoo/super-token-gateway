import { Amount } from '@gateway/console-ui/display/amount'
import {
  formatCurrencyAtoms,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { AlertTriangle } from 'lucide-react'
import {
  type AdminOrgBudgetSummary,
  type AdminMemberAllocation,
  type AdminOrg,
} from '@/api/ops'
import {
  computeAllocationUsage,
  formatBudgetAvailableBreakdown,
  parseAtomsBigInt,
} from './org-balance-helpers'

function computeOverallocatedDelta(
  remainingAtoms: string,
  availableAtoms: string
): string | null {
  try {
    const diff = BigInt(remainingAtoms) - BigInt(availableAtoms)
    return diff > 0n ? diff.toString() : null
  } catch {
    return null
  }
}

export function OrgAllocationsSummary({
  org,
  items,
  budgetSummary,
  registry,
}: {
  org: AdminOrg
  items: readonly AdminMemberAllocation[]
  budgetSummary?: AdminOrgBudgetSummary | null
  registry: CurrencyRegistry
}) {
  const overallocatedDelta =
    budgetSummary && budgetSummary.overallocated
      ? computeOverallocatedDelta(
          budgetSummary.total_allocation_remaining_atoms,
          budgetSummary.wallet_available_atoms
        )
      : null
  const totalOverspentAtoms = budgetSummary
    ? parseAtomsBigInt(budgetSummary.total_allocation_overspent_atoms)
    : 0n
  const derivedOverspentAtoms = items.reduce(
    (sum, item) =>
      item.revoked_at
        ? sum
        : sum +
          parseAtomsBigInt(
            computeAllocationUsage({
              allocatedAtoms: item.allocated_atoms,
              spentAtoms: item.spent_atoms,
              overspentAtoms: item.overspent_atoms,
            }).overspentAtoms
          ),
    0n
  )
  const effectiveTotalOverspent =
    totalOverspentAtoms > 0n ? totalOverspentAtoms : derivedOverspentAtoms
  const hasOverspentMember =
    Boolean(budgetSummary?.has_overspent_member) || effectiveTotalOverspent > 0n

  return (
    <>
      {hasOverspentMember && (
        <Alert variant='destructive'>
          <AlertTriangle className='size-4' />
          <AlertTitle>存在成员子配额超支</AlertTitle>
          <AlertDescription className='text-[12px]'>
            当前存在成员实际消费超出已分配配额上限
            {effectiveTotalOverspent > 0n
              ? `（合计已超支 +${formatCurrencyAtoms(
                  effectiveTotalOverspent,
                  budgetSummary?.currency ?? org.settlement_currency,
                  { registry }
                )}）`
              : ''}
            ，请核查并发结算流水并及时调整成员配额。
          </AlertDescription>
        </Alert>
      )}

      {budgetSummary && (
        <div className='grid grid-cols-1 items-stretch gap-3.5 sm:grid-cols-3'>
          <div className='token-well flex flex-col justify-between gap-2 p-4'>
            <div className='text-[12px] font-medium text-[var(--text-muted)]'>
              组织可用余额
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

          <div className='token-well flex flex-col justify-between gap-2 p-4'>
            <div className='text-[12px] font-medium text-[var(--text-muted)]'>
              成员已分配总额
            </div>
            <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
              <Amount
                atoms={budgetSummary.total_allocated_atoms}
                currency={budgetSummary.currency}
                registry={registry}
              />
            </div>
            <div className='text-[11.5px] text-[var(--text-muted)]'>
              {budgetSummary.active_allocation_count} 位有效配额成员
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
                成员剩余配额总和
              </span>
              {budgetSummary.overallocated && (
                <Badge variant='warning' className='px-1.5 py-0 text-[11px]'>
                  超配预警
                </Badge>
              )}
            </div>
            <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
              <Amount
                atoms={budgetSummary.total_allocation_remaining_atoms}
                currency={budgetSummary.currency}
                registry={registry}
              />
            </div>
            <div
              className={cn(
                'font-mono-tabular text-[11.5px]',
                budgetSummary.overallocated
                  ? 'text-[var(--status-warning)]'
                  : 'text-[var(--text-muted)]'
              )}
            >
              {budgetSummary.overallocated && overallocatedDelta ? (
                <span>
                  超出可用余额{' '}
                  <Amount
                    atoms={overallocatedDelta}
                    currency={budgetSummary.currency}
                    registry={registry}
                  />
                </span>
              ) : budgetSummary.overallocated ? (
                '成员剩余配额总和超出可用余额'
              ) : (
                '组织预算余额充足'
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
