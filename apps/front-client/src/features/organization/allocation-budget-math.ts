import { atomsShare } from '@gateway/console-ui/lib/money'
import { type MemberAllocation, type OrgBudgetSummary } from '@/api/enterprise'

export type AllocationProgressMetrics = {
  spentBig: bigint
  allocBig: bigint
  overspentBig: bigint
  isOverspent: boolean
  rawPct: number
  barWidth: number
}

export function allocationStatusOf(
  allocation: Pick<MemberAllocation, 'revoked_at' | 'expires_at'>,
  nowMs: number = Date.now()
): 'ACTIVE' | 'EXPIRED' | 'REVOKED' {
  if (allocation.revoked_at) return 'REVOKED'
  if (allocation.expires_at && Date.parse(allocation.expires_at) <= nowMs) {
    return 'EXPIRED'
  }
  return 'ACTIVE'
}

export function computeAllocationProgress(
  allocation: Pick<
    MemberAllocation,
    'spent_atoms' | 'allocated_atoms' | 'overspent_atoms'
  >
): AllocationProgressMetrics {
  const spentBig = BigInt(allocation.spent_atoms)
  const allocBig = BigInt(allocation.allocated_atoms)
  const overspentBig =
    allocation.overspent_atoms !== undefined
      ? BigInt(allocation.overspent_atoms)
      : spentBig > allocBig
        ? spentBig - allocBig
        : 0n
  const isOverspent = overspentBig > 0n
  const rawPct =
    allocBig > 0n
      ? Number((spentBig * 1000n) / allocBig) / 10
      : atomsShare(allocation.spent_atoms, allocation.allocated_atoms)
  const barWidth = Math.min(100, rawPct)
  return {
    spentBig,
    allocBig,
    overspentBig,
    isOverspent,
    rawPct,
    barWidth,
  }
}

export function hasOverspentSummaryTotal(
  summary: Pick<
    OrgBudgetSummary,
    'has_overspent_member' | 'total_allocation_overspent_atoms'
  >
): boolean {
  return (
    Boolean(summary.has_overspent_member) &&
    BigInt(summary.total_allocation_overspent_atoms ?? '0') > 0n
  )
}
