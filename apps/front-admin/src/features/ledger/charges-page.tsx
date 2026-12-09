import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import { Download } from 'lucide-react'
import { type Charge } from '@/api/finance'
import { formatDateTime } from '@/lib/datetime'
import { atomsToDecimal } from '@/lib/money'
import { statusOptions } from '@/lib/status'
import { Button } from '@/components/ui/button'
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
import { BillingAccountFilter } from '@/features/shared/entity-filter'
import { BillingAccountName, ChannelName } from '@/features/shared/entity-name'
import { ChargeAdjustDialog, RefundDialog } from './charge-dialogs'

type ChargeAction = { name: 'detail' | 'refund' | 'adjust'; charge: Charge }

const filters: FilterField[] = [
  { key: 'request_id', label: '请求 ID' },
  {
    key: 'billing_account_id',
    label: '计费账户',
    control: BillingAccountFilter,
  },
  { key: 'api_key_id', label: 'API Key ID' },
  { key: 'outcome', label: '结果', options: statusOptions('charge') },
  { key: 'from', label: '开始时间', type: 'datetime' },
  { key: 'to', label: '结束时间', type: 'datetime' },
]

function usageTokenSummary(usage: Charge['usage']) {
  if (!usage || typeof usage !== 'object') return '—'
  const input = usage.input_tokens ?? usage.prompt_tokens
  const output = usage.output_tokens ?? usage.completion_tokens
  const cached = usage.cached_input_tokens
  if (input === undefined && output === undefined) return '—'
  const base = `${String(input ?? 0)} / ${String(output ?? 0)}`
  return cached && String(cached) !== '0'
    ? `${base} (缓存 ${String(cached)})`
    : base
}

function escapeCsvCell(value: string) {
  return `"${value.replaceAll('"', '""')}"`
}

function downloadChargesCsv(rows: Charge[]) {
  const header = [
    'created_at',
    'request_id',
    'billing_account_id',
    'model',
    'channel_id',
    'outcome',
    'currency',
    'customer_amount',
    'refunded_amount',
    'supplier_currency',
    'supplier_cost',
    'conversion_currency',
    'converted_supplier_cost',
    'gross_margin',
  ]
  const lines = [
    header.join(','),
    ...rows.map((row) => {
      const convertedMargin =
        row.converted_gross_margin_atoms ?? row.gross_margin_atoms
      return [
        row.created_at,
        row.request_id,
        row.billing_account_id,
        row.model,
        row.channel_id ?? '',
        row.outcome,
        row.currency,
        atomsToDecimal(row.customer_atoms),
        atomsToDecimal(row.refunded_atoms),
        row.supplier_currency ?? '',
        atomsToDecimal(row.supplier_cost_atoms),
        row.conversion_currency ?? row.currency,
        row.converted_supplier_cost_atoms
          ? atomsToDecimal(row.converted_supplier_cost_atoms)
          : '',
        convertedMargin ? atomsToDecimal(convertedMargin) : '',
      ]
        .map(escapeCsvCell)
        .join(',')
    }),
  ]
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `charges-${new Date().toISOString().slice(0, 10)}.csv`
  link.click()
  URL.revokeObjectURL(url)
}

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
            value: (
              <BillingAccountName
                id={charge.billing_account_id}
                name={charge.billing_account_name}
                currency={charge.currency}
              />
            ),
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
              <div className='space-y-0.5'>
                <Amount
                  atoms={charge.supplier_cost_atoms}
                  currency={supplierCurrency}
                />
                {charge.converted_supplier_cost_atoms &&
                  supplierCurrency &&
                  supplierCurrency !== currency && (
                    <div className='text-xs text-muted-foreground'>
                      折合{' '}
                      <Amount
                        atoms={charge.converted_supplier_cost_atoms}
                        currency={charge.conversion_currency ?? currency}
                        compact
                      />
                    </div>
                  )}
              </div>
            ),
          },
          {
            label: '毛利',
            value:
              (charge.converted_gross_margin_atoms ??
                charge.gross_margin_atoms) === null ? (
                '缺少折算汇率，暂无法计算'
              ) : (
                <Amount
                  atoms={
                    charge.converted_gross_margin_atoms ??
                    charge.gross_margin_atoms
                  }
                  currency={charge.conversion_currency ?? currency}
                />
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
        <BillingAccountName
          id={row.original.billing_account_id}
          name={row.original.billing_account_name}
          currency={row.original.currency}
        />
      ),
    },
    { accessorKey: 'model', header: '模型' },
    {
      accessorKey: 'channel_id',
      header: '命中渠道',
      cell: ({ row }) => <ChannelName id={row.original.channel_id} />,
    },
    {
      id: 'tokens',
      header: 'Token（入/出）',
      cell: ({ row }) => (
        <span className='text-xs text-muted-foreground tabular-nums'>
          {usageTokenSummary(row.original.usage)}
        </span>
      ),
    },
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
        <Amount
          atoms={original.customer_atoms}
          currency={original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'refunded_atoms',
      header: '已退款',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.refunded_atoms}
          currency={original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'supplier_cost_atoms',
      header: '上游成本',
      cell: ({ row: { original } }) => (
        <Amount
          atoms={original.supplier_cost_atoms}
          currency={original.supplier_currency ?? undefined}
          compact
        />
      ),
    },
    {
      id: 'gross_margin',
      header: '折算毛利',
      cell: ({ row: { original } }) => {
        const margin =
          original.converted_gross_margin_atoms ?? original.gross_margin_atoms
        return margin === null ? (
          <span className='text-xs text-muted-foreground'>待折算</span>
        ) : (
          <Amount
            atoms={margin}
            currency={original.conversion_currency ?? original.currency}
            compact
          />
        )
      },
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
      description='查看每次请求的客户费用、上游成本与折算毛利，并处理退款和调账。'
    >
      <ResourceTable
        resource='charges'
        fetchPage={financeApi.listCharges}
        columns={columns}
        filters={filters}
        toolbarActions={(rows) => (
          <Button
            size='sm'
            variant='outline'
            disabled={rows.length === 0}
            onClick={() => downloadChargesCsv(rows)}
          >
            <Download /> 导出当前页 CSV
          </Button>
        )}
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
