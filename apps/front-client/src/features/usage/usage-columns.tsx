import { type ColumnDef } from '@tanstack/react-table'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { Button } from '@gateway/console-ui/ui/button'
import { type SettlementCurrency } from '@gateway/kernel'
import { type UsageCharge } from '@/api/billing'
import { formatOperationLabel } from '@/lib/operations'
import { StatusBadge } from '@/components/display/status-badge'
import { formatUsageCount, type ModelRollupRow } from './usage-aggregations'

export function buildRollupModelColumns(
  modelNameById: ReadonlyMap<string, string>,
  currency: SettlementCurrency
): ColumnDef<ModelRollupRow>[] {
  return [
    {
      accessorKey: 'model_id',
      header: '模型',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {modelNameById.get(row.original.model_id) ?? row.original.model_id}
        </span>
      ),
    },
    {
      accessorKey: 'requests',
      header: '请求数',
      cell: ({ row }) => formatUsageCount(row.original.requests),
    },
    {
      accessorKey: 'errors',
      header: '错误数',
      cell: ({ row }) => formatUsageCount(row.original.errors),
    },
    {
      accessorKey: 'inputTokens',
      header: '输入 Token',
      cell: ({ row }) => formatUsageCount(row.original.inputTokens),
    },
    {
      accessorKey: 'outputTokens',
      header: '输出 Token',
      cell: ({ row }) => formatUsageCount(row.original.outputTokens),
    },
    {
      accessorKey: 'cacheReadTokens',
      header: '缓存读取',
      cell: ({ row }) => formatUsageCount(row.original.cacheReadTokens),
    },
    {
      accessorKey: 'reasoningTokens',
      header: '推理 Token',
      cell: ({ row }) => formatUsageCount(row.original.reasoningTokens),
    },
    {
      accessorKey: 'netCost',
      header: '净费用',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.netCost}
          currency={currency}
          className='font-mono'
        />
      ),
    },
  ]
}

export function buildUsageChargeColumns(
  modelNameById: ReadonlyMap<string, string>,
  onSelectCharge: (charge: UsageCharge) => void
): ColumnDef<UsageCharge>[] {
  return [
    {
      accessorKey: 'created_at',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'request_id',
      header: '请求 ID',
      cell: ({ row }) => (
        <CopyableText
          value={row.original.request_id}
          className='font-mono text-xs'
        />
      ),
    },
    {
      accessorKey: 'model_id',
      header: '模型',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {modelNameById.get(row.original.model_id) ??
            row.original.model_id.slice(0, 8)}
        </span>
      ),
    },
    {
      accessorKey: 'operation',
      header: '操作',
      cell: ({ row }) => (
        <span className='text-xs'>
          {formatOperationLabel(row.original.operation)}
        </span>
      ),
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='chargeStatus' value={row.original.status} />
      ),
    },
    {
      id: 'tokens',
      header: '输入 / 输出 Token',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {formatUsageCount(row.original.input_tokens)} /{' '}
          {formatUsageCount(row.original.output_tokens)}
        </span>
      ),
    },
    {
      accessorKey: 'customer_cost_atoms',
      header: '计费金额',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.customer_cost_atoms}
          currency={row.original.customer_currency}
          className='font-mono'
        />
      ),
    },
    {
      accessorKey: 'latency_ms',
      header: '耗时 / TTFT',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {row.original.latency_ms} ms
          {row.original.ttft_ms !== null ? ` / ${row.original.ttft_ms} ms` : ''}
        </span>
      ),
    },
    {
      id: 'detail',
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='ghost'
          onClick={() => onSelectCharge(row.original)}
        >
          详情
        </Button>
      ),
    },
  ]
}
