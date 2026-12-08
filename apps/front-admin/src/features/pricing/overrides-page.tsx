import { useState } from 'react'
import { type ColumnDef } from '@tanstack/react-table'
import { catalogApi } from '@/api'
import { Plus } from 'lucide-react'
import { type PricingOverride } from '@/api/catalog'
import { formatRatioPercent } from '@/lib/ratio'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { SyncBadge } from '@/components/display/sync-badge'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { BillingAccountFilter } from '@/features/shared/entity-filter'
import { BillingAccountName } from '@/features/shared/entity-name'
import { optionLabel } from '@/features/shared/options'
import { OverrideDialog } from './override-dialog'
import { overrideKindOptions } from './pricing-options'

const filters: FilterField[] = [
  {
    key: 'billing_account_id',
    label: '计费账户',
    control: BillingAccountFilter,
  },
]

export function PricingOverridesPage() {
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<PricingOverride | null>(null)

  const columns: ColumnDef<PricingOverride>[] = [
    {
      accessorKey: 'billingAccountId',
      header: '计费账户',
      cell: ({ row }) => (
        <BillingAccountName id={row.original.billingAccountId} />
      ),
    },
    {
      accessorKey: 'modelName',
      header: '模型',
      cell: ({ row }) =>
        row.original.modelName === '*' ? '全部模型' : row.original.modelName,
    },
    {
      accessorKey: 'operation',
      header: '操作类型',
      cell: ({ row }) =>
        row.original.operation === '*' ? '全部操作' : row.original.operation,
    },
    {
      accessorKey: 'overrideKind',
      header: '定价方式',
      cell: ({ row }) =>
        optionLabel(overrideKindOptions, row.original.overrideKind),
    },
    {
      id: 'value',
      header: '价格或倍率',
      cell: ({ row }) =>
        row.original.overrideKind === 'EXACT_PRICE' ? (
          <CopyableText value={row.original.billingPriceId} />
        ) : (
          formatRatioPercent(
            row.original.multiplierNumerator,
            row.original.multiplierDenominator
          )
        ),
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='enabled' value={row.original.enabled} />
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
      title='客户专属价'
      description='为单个计费账户指定模型价格或价格倍率。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus /> 新建专属价
        </Button>
      }
    >
      <ResourceTable
        resource='pricing-overrides'
        fetchPage={catalogApi.listPricingOverrides}
        columns={columns}
        filters={filters}
        getRowId={(override) => override.id}
      />
      {creating && <OverrideDialog onClose={() => setCreating(false)} />}
      {editing && (
        <OverrideDialog override={editing} onClose={() => setEditing(null)} />
      )}
    </PageLayout>
  )
}
