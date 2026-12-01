import { type ColumnDef } from '@tanstack/react-table'
import { type SummaryDimension } from '@/api/finance'
import { Amount } from '@/components/display/amount'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { RankedBars } from './ranked-bars'
import { rankByRevenue } from './summary'

type RevenueBreakdownProps = {
  title: string
  rows: SummaryDimension[]
  currency: string
  labelOf: (key: string) => string
}

export function RevenueBreakdown({
  title,
  rows,
  currency,
  labelOf,
}: RevenueBreakdownProps) {
  const ranked = rankByRevenue(rows, currency)
  const columns: ColumnDef<SummaryDimension>[] = [
    {
      accessorKey: 'key',
      header: '名称',
      cell: ({ row }) => labelOf(row.original.key),
    },
    { accessorKey: 'charge_count', header: '费用笔数' },
    {
      accessorKey: 'net_customer_revenue_atoms',
      header: '净收入',
      cell: ({ row }) => (
        <Amount atoms={row.original.net_customer_revenue_atoms} />
      ),
    },
    {
      accessorKey: 'supplier_cost_atoms',
      header: '上游成本',
      cell: ({ row }) => <Amount atoms={row.original.supplier_cost_atoms} />,
    },
    {
      accessorKey: 'gross_margin_atoms',
      header: '毛利',
      cell: ({ row }) => <Amount atoms={row.original.gross_margin_atoms} />,
    },
  ]
  return (
    <SectionCard
      title={title}
      description={`按净收入排序，最多显示 10 项，单位 ${currency}。后端最多返回 50 行，且包含所有币种，因此排行可能不完整。`}
    >
      <RankedBars rows={ranked} currency={currency} labelOf={labelOf} />
      {ranked.length > 0 && (
        <details>
          <summary className='cursor-pointer text-sm'>查看数据表</summary>
          <div className='mt-3'>
            <DataGrid
              rows={ranked}
              columns={columns}
              getRowId={(row) => row.key}
            />
          </div>
        </details>
      )}
    </SectionCard>
  )
}
