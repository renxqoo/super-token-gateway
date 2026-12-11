import { type UpstreamBalance } from '@/api/upstream'

export function availableUpstreamAtoms(balance: UpstreamBalance): string {
  return (
    BigInt(balance.balance_atoms) - BigInt(balance.reserved_atoms)
  ).toString()
}

function activityRank(balance: UpstreamBalance): number {
  if (BigInt(balance.spent_atoms) > 0n || BigInt(balance.reserved_atoms) > 0n) {
    return 0
  }
  if (balance.balance_atoms !== '0') return 1
  return 2
}

export function sortUpstreamBalances(
  balances: readonly UpstreamBalance[]
): UpstreamBalance[] {
  return [...balances].sort((a, b) => {
    const rankDiff = activityRank(a) - activityRank(b)
    return rankDiff || a.currency.localeCompare(b.currency)
  })
}

export function defaultUpstreamCurrency(
  balances?: readonly UpstreamBalance[]
): string {
  if (!balances) return ''
  const [first, second] = sortUpstreamBalances(balances)
  if (!first) return ''
  if (second && activityRank(first) === activityRank(second)) return ''
  return first.currency
}
