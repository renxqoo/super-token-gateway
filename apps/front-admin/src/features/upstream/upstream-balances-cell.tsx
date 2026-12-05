import { type UpstreamBalance } from '@/api/upstream'
import { Badge } from '@/components/ui/badge'
import { Amount } from '@/components/display/amount'
import { sortUpstreamBalances } from './upstream-balance-utils'

export function UpstreamBalancesCell({
  balances,
  onSelect,
}: {
  balances?: readonly UpstreamBalance[]
  onSelect: () => void
}) {
  if (balances === undefined) {
    return <span className='text-muted-foreground'>无法获取</span>
  }
  if (balances.length === 0) {
    return <span className='text-muted-foreground'>暂无余额</span>
  }
  const sorted = sortUpstreamBalances(balances)
  return (
    <button
      type='button'
      onClick={onSelect}
      className='flex flex-col items-start gap-1 rounded px-1 py-0.5 text-start transition-colors hover:bg-muted/60'
    >
      {sorted.map((item) => (
        <span
          key={item.currency}
          className='flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm'
        >
          <Badge variant='outline' className='font-mono text-[11px]'>
            {item.currency}
          </Badge>
          <Amount
            atoms={item.balance_atoms}
            currency={item.currency}
            className='font-medium'
          />
          <span className='text-xs text-muted-foreground'>
            已用 <Amount atoms={item.spent_atoms} currency={item.currency} />
          </span>
          {item.reserved_atoms !== '0' && (
            <span className='text-xs text-muted-foreground'>
              预占{' '}
              <Amount atoms={item.reserved_atoms} currency={item.currency} />
            </span>
          )}
        </span>
      ))}
    </button>
  )
}
