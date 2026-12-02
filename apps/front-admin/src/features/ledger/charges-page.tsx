import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { type Charge } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { statusOptions } from '@/lib/status'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { BillingAccountName, ChannelName } from '@/features/shared/entity-name'
import { ChargeAdjustDialog, RefundDialog } from './charge-dialogs'

type ChargeAction = { name: 'detail' | 'refund' | 'adjust'; charge: Charge }

const filters: FilterField[] = [
  { key: 'request_id', label: '请求 ID' },
  { key: 'billing_account_id', label: '计费账户 ID' },
  { key: 'api_key_id', label: 'API Key ID' },
  { key: 'outcome', label: '结果', options: statusOptions('charge') },
  { key: 'from', label: '开始时间', type: 'datetime' },
  { key: 'to', label: '结束时间', type: 'datetime' },
]

export function ChargeDetails({ charge }: { charge: Charge }) {
  const { currency } = charge
  const supplierCurrency = charge.supplier_currency ?? undefined
  return (
    <>
      <DetailList
        items={[
          { label: '费用 ID', value: <CopyableText value={charge.id} /> },
          {
            label: '结果',
            value: <StatusBadge domain='charge' value={charge.outcome} />,
          },
          {
            label: '计费账户',
            value: <BillingAccountName id={charge.billing_account_id} />,
          },
          { label: '渠道', value: <ChannelName id={charge.channel_id} /> },
          { label: '模型', value: charge.model },
          { label: '操作类型', value: charge.operation },
          {
            label: '客户费用',
            value: <Amount atoms={charge.customer_atoms} currency={currency} />,
          },
          {
            label: '已支付',
            value: <Amount atoms={charge.funded_atoms} currency={currency} />,
          },
          {
            label: '欠款',
            value: <Amount atoms={charge.debt_atoms} currency={currency} />,
          },
          {
            label: '已退款',
            value: <Amount atoms={charge.refunded_atoms} currency={currency} />,
          },
          {
            label: '净收入',
            value: (
              <Amount atoms={charge.net_revenue_atoms} currency={currency} />
            ),
          },
          {
            label: '上游成本',
            value: (
              <Amount
                atoms={charge.supplier_cost_atoms}
                currency={supplierCurrency}
              />
            ),
          },
          {
            label: '毛利',
            value:
              charge.gross_margin_atoms === null ? (
                '币种不同，无法计算'
              ) : (
                <Amount atoms={charge.gross_margin_atoms} currency={currency} />
              ),
          },
          {
            label: 'API Key ID',
            value: <CopyableText value={charge.api_key_id} />,
          },
          {
            label: '上游成本版本',
            value: <CopyableText value={charge.cost_version_id} />,
          },
          { label: '创建时间', value: formatDateTime(charge.created_at) },
        ]}
      />
      <div className='space-y-2'>
        <h3 className='font-medium'>用量</h3>
        <JsonView value={charge.usage} />
      </div>
    </>
  )
}

export function ChargesPage() {
  const [action, setAction] = useState<ChargeAction | null>(null)
  const close = () => setAction(null)

  const columns: ColumnDef<Charge>[] = [
    {
      accessorKey: 'created_at',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'request_id',
      header: '请求',
      cell: ({ row }) => (
        <Link
          to='/requests/$requestId'
          params={{ requestId: row.original.request_id }}
          className='font-mono text-xs underline underline-offset-4'
        >
          {row.original.request_id.slice(0, 8)}
        </Link>
      ),
    },
    {
      accessorKey: 'billing_account_id',
      header: '计费账户',
      cell: ({ row }) => (
        <BillingAccountName id={row.original.billing_account_id} />
      ),
    },
    { accessorKey: 'model', header: '模型' },
    {
      accessorKey: 'outcome',
      header: '结果',
      cell: ({ row }) => (
        <StatusBadge domain='charge' value={row.original.outcome} />
      ),
    },
    {
      accessorKey: 'customer_atoms',
      header: '客户费用',
      cell: ({ row: { original } }) => (
        <Amount atoms={original.customer_atoms} currency={original.currency} />
      ),
    },
    {
      accessorKey: 'refunded_atoms',
      header: '已退款',
      cell: ({ row: { original } }) => (
        <Amount atoms={original.refunded_atoms} currency={original.currency} />
      ),
    },
    {
      accessorKey: 'supplier_cost_atoms',
      header: '上游成本',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.supplier_cost_atoms}
          currency={original.supplier_currency ?? undefined}
        />
      ),
    },
    {
      id: 'actions',
      cell: ({ row: { original: charge } }) => (
        <RowActions
          actions={[
            {
              label: '查看详情',
              onSelect: () => setAction({ name: 'detail', charge }),
            },
            {
              label: '退款',
              destructive: true,
              onSelect: () => setAction({ name: 'refund', charge }),
            },
            {
              label: '调账',
              onSelect: () => setAction({ name: 'adjust', charge }),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <PageLayout
      title='费用明细'
      description='查看每次请求的客户费用和上游成本，并处理退款和调账。'
    >
      <ResourceTable
        resource='charges'
        fetchPage={financeApi.listCharges}
        columns={columns}
        filters={filters}
        getRowId={(charge) => charge.id}
      />
      <DetailSheet
        open={action?.name === 'detail'}
        title='费用详情'
        onClose={close}
      >
        {action && <ChargeDetails charge={action.charge} />}
      </DetailSheet>
      {action?.name === 'refund' && (
        <RefundDialog charge={action.charge} onClose={close} />
      )}
      {action?.name === 'adjust' && (
        <ChargeAdjustDialog charge={action.charge} onClose={close} />
      )}
    </PageLayout>
  )
}
