import { useState } from 'react'
import { type ColumnDef } from '@tanstack/react-table'
import { catalogApi } from '@/api'
import { Plus } from 'lucide-react'
import { type PricingTemplate } from '@/api/catalog'
import { ratesToRows } from '@/lib/pricing'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { SyncBadge } from '@/components/display/sync-badge'
import { PageLayout } from '@/components/page/page-layout'
import { ResourceTable, RowActions } from '@/components/resource-table'
import { optionLabel } from '@/features/shared/options'
import { pricingBasisOptions, pricingSideOptions } from './pricing-options'
import { TemplateDialog } from './template-dialog'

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
    { accessorKey: 'currency', header: '币种' },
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
        getRowId={(template) => template.id}
      />
      {creating && <TemplateDialog onClose={() => setCreating(false)} />}
      {editing && (
        <TemplateDialog template={editing} onClose={() => setEditing(null)} />
      )}
    </PageLayout>
  )
}
