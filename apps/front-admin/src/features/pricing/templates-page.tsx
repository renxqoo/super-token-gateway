import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { catalogApi } from '@/api'
import { Plus } from 'lucide-react'
import { type PricingTemplate } from '@/api/catalog'
import { billingUnitLabel } from '@/lib/money'
import { ratesToRows } from '@/lib/pricing'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { SyncBadge } from '@/components/display/sync-badge'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { BillingUnitFilter } from '@/features/shared/currency-select'
import { optionLabel } from '@/features/shared/options'
import { pricingBasisOptions, pricingSideOptions } from './pricing-options'
import { TemplateDialog } from './template-dialog'

const filters: FilterField[] = [
  { key: 'search', label: '关键词' },
  { key: 'side', label: '筛选用途', options: pricingSideOptions },
  { key: 'currency', label: '筛选单位', control: BillingUnitFilter },
]

export function PricingTemplatesPage() {
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<PricingTemplate | null>(null)

  const columns: ColumnDef<PricingTemplate>[] = [
    { accessorKey: 'name', header: '模板名称' },
    {
      accessorKey: 'side',
      header: '用途',
      cell: ({ row }) => optionLabel(pricingSideOptions, row.original.side),
    },
    {
      accessorKey: 'currency',
      header: '计费单位',
      cell: ({ row }) => billingUnitLabel(row.original.currency),
    },
    {
      accessorKey: 'boundRouteCount',
      header: '已绑定路由',
      cell: ({ row }) => {
        const count = row.original.boundRouteCount
        if (count === undefined) return '—'
        return count > 0 ? (
          <Link
            to='/models'
            search={{ tab: 'routes' } as never}
            className='text-sm text-primary underline-offset-4 hover:underline'
          >
            {count} 条路由
          </Link>
        ) : (
          <span className='text-xs text-muted-foreground'>未绑定</span>
        )
      },
    },
    {
      accessorKey: 'basis',
      header: '计费依据',
      cell: ({ row }) => optionLabel(pricingBasisOptions, row.original.basis),
    },
    {
      accessorKey: 'rates',
      header: '计费项',
      cell: ({ row }) => (
        <ul className='space-y-0.5 text-xs'>
          {ratesToRows(row.original.rates).map(({ dimension, price, per }) => (
            <li key={dimension}>
              {dimension}：{price} / {per}
            </li>
          ))}
        </ul>
      ),
    },
    {
      accessorKey: 'currentPriceVersionId',
      header: '当前价格版本',
      cell: ({ row }) => (
        <CopyableText value={row.original.currentPriceVersionId} />
      ),
    },
    {
      accessorKey: 'syncStatus',
      header: '同步',
      cell: ({ row }) => <SyncBadge row={row.original} />,
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <RowActions
          actions={[
            { label: '编辑', onSelect: () => setEditing(row.original) },
          ]}
        />
      ),
    },
  ]

  return (
    <PageLayout
      title='价格模板'
      description='管理客户售价和上游成本。修改后会生成新的价格版本，并自动更新已绑定该模板的路由。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus /> 新建模板
        </Button>
      }
    >
      <ResourceTable
        resource='pricing-templates'
        fetchPage={catalogApi.listPricingTemplates}
        columns={columns}
        filters={filters}
        getRowId={(template) => template.id}
      />
      {creating && <TemplateDialog onClose={() => setCreating(false)} />}
      {editing && (
        <TemplateDialog template={editing} onClose={() => setEditing(null)} />
      )}
    </PageLayout>
  )
}
