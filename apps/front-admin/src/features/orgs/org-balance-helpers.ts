import {
  formatCurrencyAtoms,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { type AdminOrg, type AdminOrgBudgetSummary } from '@/api/ops'

export function parseAtomsBigInt(value: string | null | undefined): bigint {
  if (!value) return 0n
  try {
    return BigInt(value)
  } catch {
    return 0n
  }
}

export function resolveOrgAvailableAtoms(
  org: Pick<AdminOrg, 'available_atoms' | 'cash_atoms'>
): string {
  return org.available_atoms !== undefined
    ? org.available_atoms
    : org.cash_atoms
}

export function formatOrgListBalanceBreakdown(
  org: Pick<
    AdminOrg,
    | 'cash_atoms'
    | 'grant_atoms'
    | 'subscription_atoms'
    | 'settlement_currency'
    | 'frozen_debt'
  >,
  registry: CurrencyRegistry
): string | null {
  const cash = parseAtomsBigInt(org.cash_atoms)
  const grant = parseAtomsBigInt(org.grant_atoms)
  const subscription = parseAtomsBigInt(org.subscription_atoms)
  const hasSecondary = grant > 0n || subscription > 0n
  const hasFrozenNegativeCash = org.frozen_debt && cash < 0n
  if (!hasSecondary && !hasFrozenNegativeCash) return null
  const currency = org.settlement_currency
  const parts = [
    `现金 ${formatCurrencyAtoms(org.cash_atoms, currency, { registry })}`,
  ]
  if (grant > 0n) {
    parts.push(`赠金 ${formatCurrencyAtoms(grant, currency, { registry })}`)
  }
  if (subscription > 0n) {
    parts.push(
      `订阅 ${formatCurrencyAtoms(subscription, currency, { registry })}`
    )
  }
  return parts.join(' · ')
}

export function formatBudgetAvailableBreakdown(
  budget: Pick<
    AdminOrgBudgetSummary,
    | 'cash_atoms'
    | 'grant_atoms'
    | 'subscription_atoms'
    | 'currency'
    | 'frozen_debt'
  >,
  registry: CurrencyRegistry
): string {
  const grant = parseAtomsBigInt(budget.grant_atoms)
  const subscription = parseAtomsBigInt(budget.subscription_atoms)
  const parts = [
    `现金 ${formatCurrencyAtoms(budget.cash_atoms, budget.currency, { registry })}`,
  ]
  if (grant > 0n) {
    parts.push(
      `赠金 ${formatCurrencyAtoms(grant, budget.currency, { registry })}`
    )
  }
  if (subscription > 0n) {
    parts.push(
      `订阅 ${formatCurrencyAtoms(subscription, budget.currency, { registry })}`
    )
  }
  const summary = parts.join(' + ')
  return budget.frozen_debt ? `欠费冻结中 · ${summary}` : summary
}

export function computeAllocationUsage(input: {
  allocatedAtoms: string
  spentAtoms?: string | null
  overspentAtoms?: string | null
}): {
  percent: number
  overspentAtoms: string
  isOverspent: boolean
} {
  const alloc = parseAtomsBigInt(input.allocatedAtoms)
  const spent = parseAtomsBigInt(input.spentAtoms)
  const explicitOverspent = parseAtomsBigInt(input.overspentAtoms)
  const derivedOverspent = spent > alloc ? spent - alloc : 0n
  const overspent =
    explicitOverspent > 0n ? explicitOverspent : derivedOverspent
  const effectiveSpent =
    spent > 0n ? spent : overspent > 0n ? alloc + overspent : 0n
  const percent =
    alloc > 0n && effectiveSpent > 0n
      ? Number((effectiveSpent * 2000n + alloc) / (2n * alloc)) / 10
      : 0
  return {
    percent,
    overspentAtoms: overspent.toString(),
    isOverspent: overspent > 0n,
  }
}

export function resolveCurrencyPrefix(
  currency: string,
  currencies: readonly { code: string; symbol: string }[]
): string | null {
  const symbol = currencies.find((c) => c.code === currency)?.symbol
  if (!symbol || symbol.length > 2 || /^[A-Za-z]+$/.test(symbol)) return null
  return symbol
}
