import { type ReactNode } from 'react'
import { type SummaryDimension } from '@/api/finance'
import { atomsShare, formatAtoms } from '@/lib/money'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { Amount } from '@/components/display/amount'

const visibleRows = 10

type RankedBarsProps = {
  rows: SummaryDimension[]
  currency: string
  labelOf: (key: string) => string
}

function RankedBar({
  row,
  label,
  share,
}: {
  row: SummaryDimension
  label: string
  share: number
}): ReactNode {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <li
          tabIndex={0}
          className='group grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 rounded-sm py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring'
        >
          <span className='truncate text-sm'>{label}</span>
          <Amount
            atoms={row.net_customer_revenue_atoms}
            compact
            className='text-sm'
          />
          <span className='col-span-2 block h-2'>
            <span
              className='block h-full rounded-e-[4px] bg-chart-1 group-hover:opacity-80'
              style={{ width: `${share}%` }}
            />
          </span>
        </li>
      </TooltipTrigger>
      <TooltipContent>
        <p className='font-medium'>
          {formatAtoms(row.net_customer_revenue_atoms)} {row.currency}
        </p>
        <p>{label}</p>
        <p>{row.charge_count} 笔费用</p>
      </TooltipContent>
    </Tooltip>
  )
}

export function RankedBars({ rows, currency, labelOf }: RankedBarsProps) {
  const shown = rows.slice(0, visibleRows)
  const maximum = shown[0]?.net_customer_revenue_atoms ?? '0'
  if (shown.length === 0)
    return <p className='text-sm text-muted-foreground'>暂无数据</p>
  return (
    <ol aria-label={`净收入排行（${currency}）`}>
      {shown.map((row) => (
        <RankedBar
          key={row.key}
          row={row}
          label={labelOf(row.key)}
          share={atomsShare(row.net_customer_revenue_atoms, maximum)}
        />
      ))}
    </ol>
  )
}
