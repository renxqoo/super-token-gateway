import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { formatPerMillionRate } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Checkbox } from '@gateway/console-ui/ui/checkbox'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { type ModelPricingRates } from '@/api/catalog'
import {
  type PricingSyncDiffItem,
  type PricingSyncDiffStatus,
  type PricingSyncPreviewResponse,
} from '@/api/pricing'
import { ProviderBadge } from '@/components/display/provider-badge'
import { StatusBadge } from '@/components/display/status-badge'

const SYNC_FILTER_LABELS: Record<'all' | PricingSyncDiffStatus, string> = {
  all: '全部',
  added: '新增',
  updated: '变更',
  unchanged: '无变化',
  skipped: '跳过',
}

function formatRatePair(rates: ModelPricingRates | null): string {
  if (!rates) return '—'
  const input = formatPerMillionRate(rates.input, 'USD')
  const output = formatPerMillionRate(rates.output, 'USD')
  return `入 ${input} / 出 ${output}`
}

function computeRateDeltaPct(
  current: ModelPricingRates | null,
  proposed: ModelPricingRates | null
): number | null {
  if (!current || !proposed) return null
  const curVal = Number(current.input) * 4 + Number(current.output)
  const propVal = Number(proposed.input) * 4 + Number(proposed.output)
  if (!Number.isFinite(curVal) || !Number.isFinite(propVal) || curVal <= 0) {
    return null
  }
  const pct = ((propVal - curVal) / curVal) * 100
  if (Math.abs(pct) < 0.05) return null
  return Math.round(pct)
}

export function PricingSyncDiffTable({
  preview,
  statusFilter,
  onStatusFilterChange,
  markupPercent,
  visibleItems,
  applicableCount,
  applicableVisibleIds,
  selectAllState,
  selectedIds,
  isApplicable,
  onToggleAllVisible,
  onToggleRow,
}: {
  preview: PricingSyncPreviewResponse
  statusFilter: 'all' | PricingSyncDiffStatus
  onStatusFilterChange: (next: 'all' | PricingSyncDiffStatus) => void
  markupPercent: string
  visibleItems: readonly PricingSyncDiffItem[]
  applicableCount: number
  applicableVisibleIds: readonly string[]
  selectAllState: boolean | 'indeterminate'
  selectedIds: ReadonlySet<string>
  isApplicable: (item: PricingSyncDiffItem) => boolean
  onToggleAllVisible: (checked: boolean) => void
  onToggleRow: (modelId: string, checked: boolean) => void
}) {
  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex flex-wrap items-center gap-2 text-[12px]'>
          <Badge variant='success' className='font-mono-tabular font-semibold'>
            新增 {preview.summary.added}
          </Badge>
          <Badge variant='warning' className='font-mono-tabular font-semibold'>
            变更 {preview.summary.updated}
          </Badge>
          <Badge variant='secondary' className='font-mono-tabular'>
            无变化 {preview.summary.unchanged}
          </Badge>
          <Badge variant='outline' className='font-mono-tabular'>
            跳过 {preview.summary.skipped}
          </Badge>
          <span className='font-mono-tabular ml-1 text-[var(--text-muted)]'>
            抓取时间 {formatDateTime(preview.fetched_at)}
          </span>
        </div>

        <div className='inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5 text-[12px]'>
          {(['all', 'added', 'updated', 'unchanged', 'skipped'] as const).map(
            (key) => (
              <button
                key={key}
                type='button'
                onClick={() => onStatusFilterChange(key)}
                className={cn(
                  'rounded-md px-2.5 py-1 whitespace-nowrap transition-colors',
                  statusFilter === key
                    ? 'bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-xs'
                    : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                {SYNC_FILTER_LABELS[key]}
              </button>
            )
          )}
        </div>
      </div>

      <DataTableCard
        isEmpty={visibleItems.length === 0}
        emptyTitle='当前筛选下无差异条目'
        emptyDescription='请切换上方状态筛选，或调整过滤模型 ID 后重新预览差异。'
        footerLeft={
          <span>
            可应用条目：{applicableCount}（需先在模型目录注册对应 public_id）
          </span>
        }
        countLabel={`共 ${visibleItems.length} 条`}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className='w-10'>
                <Checkbox
                  aria-label='全选当前可应用模型'
                  checked={selectAllState}
                  disabled={applicableVisibleIds.length === 0}
                  onCheckedChange={(value) =>
                    onToggleAllVisible(value === true)
                  }
                />
              </TableHead>
              <TableHead>模型 ID</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className='text-right'>
                当前上游成本 (USD/1M)
              </TableHead>
              <TableHead className='text-right'>建议上游成本</TableHead>
              <TableHead className='text-right'>
                建议客户价 (+{markupPercent || '0'}%)
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleItems.map((item) => {
              const canApply = isApplicable(item)
              const checked =
                item.model_id !== null && selectedIds.has(item.model_id)
              const deltaPct = computeRateDeltaPct(
                item.current_supplier_rates_usd,
                item.proposed_supplier_rates_usd
              )
              const mutedRow =
                item.status === 'skipped' || item.status === 'unchanged'
              return (
                <TableRow key={`${item.public_id}-${item.status}`}>
                  <TableCell>
                    <Checkbox
                      aria-label={`选择应用 ${item.public_id}`}
                      disabled={!canApply}
                      checked={checked}
                      onCheckedChange={(value) => {
                        if (item.model_id) {
                          onToggleRow(item.model_id, value === true)
                        }
                      }}
                    />
                  </TableCell>
                  <TableCell>
                    <div className='flex items-center gap-2'>
                      <ProviderBadge provider={item.public_id} />
                      <span
                        className={cn(
                          'font-mono-tabular text-[13px] font-semibold whitespace-nowrap',
                          item.status === 'skipped'
                            ? 'text-[var(--text-muted)]'
                            : 'text-[var(--text-primary)]'
                        )}
                      >
                        {item.public_id}
                      </span>
                    </div>
                    {(item.model_id === null || item.reason) && (
                      <div className='mt-1 flex flex-wrap items-center gap-1.5'>
                        {item.model_id === null && (
                          <Badge variant='outline' className='text-[10.5px]'>
                            未在模型目录注册
                          </Badge>
                        )}
                        {item.reason && (
                          <span className='text-[11.5px] text-[var(--text-muted)]'>
                            原因：{item.reason}
                          </span>
                        )}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusBadge
                      domain='pricingSyncStatus'
                      value={item.status}
                    />
                  </TableCell>
                  <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap text-[var(--text-secondary)]'>
                    {item.current_supplier_rates_usd
                      ? formatRatePair(item.current_supplier_rates_usd)
                      : '— (未录入)'}
                  </TableCell>
                  <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap'>
                    <span
                      className={cn(
                        mutedRow
                          ? 'text-[var(--text-muted)]'
                          : 'font-semibold text-[var(--text-primary)]'
                      )}
                    >
                      {formatRatePair(item.proposed_supplier_rates_usd)}
                    </span>
                    {deltaPct !== null && (
                      <span
                        className={cn(
                          'ml-1.5 inline-flex items-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap',
                          deltaPct < 0
                            ? 'bg-[var(--status-success-bg)] text-[var(--status-success)]'
                            : 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                        )}
                      >
                        {deltaPct < 0 ? `↓ ${deltaPct}%` : `↑ +${deltaPct}%`}
                      </span>
                    )}
                  </TableCell>
                  <TableCell
                    className={cn(
                      'font-mono-tabular text-right text-[12.5px] whitespace-nowrap',
                      mutedRow
                        ? 'text-[var(--text-muted)]'
                        : 'font-semibold text-[var(--brand-text)]'
                    )}
                  >
                    {formatRatePair(item.proposed_customer_rates_usd)}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </DataTableCard>
    </div>
  )
}
