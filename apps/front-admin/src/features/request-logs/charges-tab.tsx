import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { channelsApi, observabilityApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { uuidSchema } from '@gateway/console-ui/lib/validation'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Download, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import {
  type AdminUsageCharge,
  type UsageChargeStatus,
} from '@/api/observability'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { ProviderBadge } from '@/components/display/provider-badge'
import { StatusBadge } from '@/components/display/status-badge'
import { CustomerFilterSelect } from '@/components/form/customer-filter-select'
import { ChargeRefundDialog } from './charge-refund-dialog'

function isoDateDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
}

function triggerCsvDownload(csv: string, filename: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function ChargesTab({
  organizationId = '',
  onOrganizationIdChange,
}: {
  organizationId?: string
  onOrganizationIdChange?: (nextOrgId: string) => void
}) {
  const { registry } = useCurrencies()
  const [fromDate, setFromDate] = useState(() => isoDateDaysAgo(30))
  const [toDate, setToDate] = useState(() => isoDateDaysAgo(0))
  const [localOrgFilter, setLocalOrgFilter] = useState('')
  const [channelFilter, setChannelFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState<'all' | UsageChargeStatus>(
    'all'
  )
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const [refundTarget, setRefundTarget] = useState<AdminUsageCharge | null>(
    null
  )

  const orgFilter = onOrganizationIdChange ? organizationId : localOrgFilter
  function setOrgFilter(nextOrgId: string) {
    if (onOrganizationIdChange) {
      onOrganizationIdChange(nextOrgId)
    } else {
      setLocalOrgFilter(nextOrgId)
    }
  }

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null
  const trimmedOrg = orgFilter.trim()
  const orgValid = !trimmedOrg || uuidSchema.safeParse(trimmedOrg).success

  const fromIso = `${fromDate}T00:00:00.000Z`
  const toIso = `${toDate}T23:59:59.999Z`

  const channelsQuery = useQuery({
    queryKey: ['admin-channels'],
    queryFn: () => channelsApi.list(),
    retry: false,
  })

  const chargesQuery = useQuery({
    queryKey: [
      'admin-charges',
      fromIso,
      toIso,
      trimmedOrg,
      channelFilter,
      statusFilter,
      currentCursor,
    ],
    enabled: orgValid,
    queryFn: () =>
      observabilityApi.listCharges({
        limit: 50,
        from: fromIso,
        to: toIso,
        ...(trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(channelFilter !== 'all' ? { channel_id: channelFilter } : {}),
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  const exportMutation = useMutation({
    mutationFn: () =>
      observabilityApi.exportChargesCsv({
        from: fromIso,
        to: toIso,
        ...(orgValid && trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(channelFilter !== 'all' ? { channel_id: channelFilter } : {}),
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
      }),
    onSuccess: (csv) => {
      triggerCsvDownload(csv, `charges-${fromDate}-${toDate}.csv`)
      toast.success('账单明细 CSV 已导出')
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  function resetPagination() {
    setCursorStack([null])
  }

  return (
    <div className='space-y-4'>
      <FilterToolbar
        rightSlot={
          <Button
            type='button'
            size='sm'
            variant='outline'
            disabled={exportMutation.isPending || !orgValid}
            onClick={() => exportMutation.mutate()}
          >
            <Download className='size-3.5' />
            {exportMutation.isPending ? '导出中…' : '导出 CSV'}
          </Button>
        }
      >
        <div className='flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2'>
          <Input
            type='date'
            aria-label='开始日期'
            value={fromDate}
            onChange={(event) => {
              setFromDate(event.target.value)
              resetPagination()
            }}
            className='font-mono-tabular h-8 w-32 border-0 bg-transparent px-1 text-[12px] shadow-none focus-visible:ring-0'
          />
          <span className='text-[11.5px] text-[var(--text-muted)]'>至</span>
          <Input
            type='date'
            aria-label='结束日期'
            value={toDate}
            onChange={(event) => {
              setToDate(event.target.value)
              resetPagination()
            }}
            className='font-mono-tabular h-8 w-32 border-0 bg-transparent px-1 text-[12px] shadow-none focus-visible:ring-0'
          />
        </div>
        <CustomerFilterSelect
          value={orgFilter}
          ariaLabel='按客户筛选账单明细'
          onChange={(nextOrgId) => {
            setOrgFilter(nextOrgId)
            resetPagination()
          }}
        />
        <Select
          value={channelFilter}
          onValueChange={(value) => {
            setChannelFilter(value)
            resetPagination()
          }}
        >
          <SelectTrigger
            aria-label='按渠道筛选'
            className='h-9 w-40 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='全部渠道' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部渠道</SelectItem>
            {(channelsQuery.data?.items ?? []).map((ch) => (
              <SelectItem key={ch.id} value={ch.id}>
                {ch.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={statusFilter}
          onValueChange={(value) => {
            setStatusFilter(value as 'all' | UsageChargeStatus)
            resetPagination()
          }}
        >
          <SelectTrigger
            aria-label='按账单状态筛选'
            className='h-9 w-32 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部状态</SelectItem>
            <SelectItem value='SETTLED'>已结算</SelectItem>
            <SelectItem value='ERROR'>异常</SelectItem>
          </SelectContent>
        </Select>
      </FilterToolbar>

      {!orgValid ? (
        <div className='rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-4 py-6 text-center'>
          <p className='text-[13px] font-semibold text-[var(--status-danger)]'>
            请输入完整有效的组织 UUID
          </p>
          <p className='mt-1 text-[12px] text-[var(--text-secondary)]'>
            请修正无效的组织 UUID 筛选条件后再查询账单明细。
          </p>
        </div>
      ) : (
        <QueryContent query={chargesQuery}>
          {({ items, next_cursor }) => (
            <DataTableCard
              isEmpty={items.length === 0}
              emptyTitle='暂无匹配的账单明细。'
              emptyDescription='可调整起止日期、组织或渠道条件后重试。'
              countLabel={`本页 ${items.length} 条 · Keyset 游标分页`}
              hasPrev={cursorStack.length > 1}
              hasNext={Boolean(next_cursor)}
              onPrev={() =>
                setCursorStack((prev) =>
                  prev.length > 1 ? prev.slice(0, -1) : prev
                )
              }
              onNext={() => {
                if (next_cursor) {
                  setCursorStack((prev) => [...prev, next_cursor])
                }
              }}
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>时间 / Charge ID</TableHead>
                    <TableHead>组织 / 模型</TableHead>
                    <TableHead className='text-right'>Tokens (入/出)</TableHead>
                    <TableHead className='text-right'>
                      客户扣费 / 已退
                    </TableHead>
                    <TableHead className='text-right'>上游成本 (USD)</TableHead>
                    <TableHead className='text-right'>状态 & 操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((charge) => {
                    const refundedBig = BigInt(charge.refunded_atoms)
                    const refundable =
                      BigInt(charge.customer_cost_atoms) - refundedBig > 0n
                    const isSelected = refundTarget?.id === charge.id
                    return (
                      <TableRow
                        key={charge.id}
                        data-state={isSelected ? 'selected' : undefined}
                      >
                        <TableCell>
                          <div className='space-y-0.5'>
                            <CopyableText
                              value={charge.id}
                              className={cn(
                                'font-semibold',
                                isSelected
                                  ? 'text-[var(--brand-on-soft)]'
                                  : 'text-[var(--text-primary)]'
                              )}
                            />
                            <div className='font-mono-tabular text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                              {formatDateTime(charge.created_at)}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className='space-y-0.5'>
                            <div className='text-[13px] font-medium text-[var(--text-primary)]'>
                              {charge.organization_name ??
                                charge.organization_id}
                            </div>
                            <div className='font-mono-tabular flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]'>
                              {(charge.model_public_id ||
                                charge.channel_name) && (
                                <ProviderBadge
                                  provider={
                                    charge.model_public_id ??
                                    charge.channel_name ??
                                    ''
                                  }
                                />
                              )}
                              <span className='truncate'>
                                {charge.model_public_id ?? charge.model_id} ·{' '}
                                {charge.operation}
                              </span>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className='font-mono-tabular text-right text-[12.5px] text-[var(--text-secondary)]'>
                          {Number(charge.input_tokens).toLocaleString()} /{' '}
                          {Number(charge.output_tokens).toLocaleString()}
                        </TableCell>
                        <TableCell className='text-right'>
                          <div className='space-y-0.5'>
                            <div className='text-[13px] font-semibold text-[var(--text-primary)]'>
                              <Amount
                                atoms={charge.customer_cost_atoms}
                                currency={charge.customer_currency}
                                registry={registry}
                              />
                            </div>
                            <div
                              className={cn(
                                'font-mono-tabular text-[11.5px]',
                                refundedBig > 0n
                                  ? 'font-medium text-[var(--status-warning)]'
                                  : 'text-[var(--text-muted)]'
                              )}
                            >
                              已退{' '}
                              <Amount
                                atoms={charge.refunded_atoms}
                                currency={charge.customer_currency}
                                registry={registry}
                              />
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className='text-right text-[12.5px] text-[var(--text-secondary)]'>
                          <Amount
                            atoms={charge.supplier_cost_usd_atoms}
                            currency='USD'
                            registry={registry}
                          />
                        </TableCell>
                        <TableCell className='w-px text-right whitespace-nowrap'>
                          <div className='inline-flex items-center justify-end gap-2.5'>
                            {charge.status === 'SETTLED' &&
                            refundedBig > 0n &&
                            refundable ? (
                              <span className='inline-flex items-center gap-1.5 rounded-full border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-0.5 text-[11.5px] font-medium whitespace-nowrap text-[var(--status-warning)]'>
                                <span
                                  aria-hidden='true'
                                  className='size-1.5 shrink-0 rounded-full bg-[var(--status-warning)]'
                                />
                                部分退款
                              </span>
                            ) : charge.status === 'SETTLED' &&
                              refundedBig > 0n &&
                              !refundable ? (
                              <span className='inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] px-2.5 py-0.5 text-[11.5px] font-medium whitespace-nowrap text-[var(--text-secondary)]'>
                                <span
                                  aria-hidden='true'
                                  className='size-1.5 shrink-0 rounded-full bg-[var(--text-muted)]'
                                />
                                已全额退款
                              </span>
                            ) : (
                              <StatusBadge
                                domain='usageChargeStatus'
                                value={charge.status}
                                dot
                              />
                            )}
                            {refundable ? (
                              <Button
                                type='button'
                                size='sm'
                                variant='outline'
                                className='border-[var(--brand-border)] text-[var(--brand-text)] hover:bg-[var(--brand-soft)]'
                                onClick={() => setRefundTarget(charge)}
                              >
                                <RotateCcw className='size-3.5' /> 退款
                              </Button>
                            ) : (
                              <span className='px-2 text-[12px] text-[var(--text-muted)]'>
                                —
                              </span>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </DataTableCard>
          )}
        </QueryContent>
      )}

      {refundTarget && (
        <ChargeRefundDialog
          key={refundTarget.id}
          charge={refundTarget}
          onClose={() => setRefundTarget(null)}
        />
      )}
    </div>
  )
}
