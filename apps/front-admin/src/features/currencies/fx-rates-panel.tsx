import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { currenciesApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { ArrowRight, Ban } from 'lucide-react'
import { toast } from 'sonner'
import { type FxRateVersionView } from '@/api/currencies'
import { describeError } from '@/lib/api-error'
import { formatRationalDisplay } from '@/lib/pricing'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'
import { CreateFxRateDialog } from './create-fx-rate-dialog'

function resolveFxStatus(
  item: FxRateVersionView,
  nowMs: number
): 'ACTIVE' | 'SCHEDULED' | 'EXPIRED' | 'CANCELLED' {
  if (item.cancelled_at) return 'CANCELLED'
  const fromMs = Date.parse(item.effective_from)
  const toMs = item.effective_to ? Date.parse(item.effective_to) : null
  if (Number.isFinite(fromMs) && fromMs > nowMs) return 'SCHEDULED'
  if (toMs !== null && Number.isFinite(toMs) && toMs <= nowMs) return 'EXPIRED'
  return 'ACTIVE'
}

export function FxRatesPanel({
  createOpen = false,
  onCreateOpenChange,
}: {
  createOpen?: boolean
  onCreateOpenChange?: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const { currencies } = useCurrencies()
  const [baseFilter, setBaseFilter] = useState('all')
  const [quoteFilter, setQuoteFilter] = useState('all')
  const [includeCancelled, setIncludeCancelled] = useState(false)
  const [cancelling, setCancelling] = useState<FxRateVersionView | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [fallbackNowMs] = useState(() => Date.now())

  const fxQuery = useQuery({
    queryKey: ['admin-fx-rates', baseFilter, quoteFilter, includeCancelled],
    queryFn: () =>
      currenciesApi.listFxRates({
        ...(baseFilter !== 'all' ? { base_currency: baseFilter } : {}),
        ...(quoteFilter !== 'all' ? { quote_currency: quoteFilter } : {}),
        include_cancelled: includeCancelled,
      }),
  })
  const comparisonNowMs = fxQuery.dataUpdatedAt || fallbackNowMs

  const cancelMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
      currenciesApi.cancelFxRate(id, reason ? { reason } : undefined),
    onSuccess: () => {
      toast.success('汇率版本已作废')
      void queryClient.invalidateQueries({ queryKey: ['admin-fx-rates'] })
      setCancelling(null)
      setCancelReason('')
    },
    onError: (err) => {
      toast.error(describeError(err).message)
    },
  })

  return (
    <div className='space-y-4'>
      <FilterToolbar
        rightSlot={
          <span className='font-mono-tabular hidden text-[12px] text-[var(--text-muted)] md:inline'>
            精确有理数存储（BigInt 分子/分母）
            {fxQuery.data ? ` · 共 ${fxQuery.data.items.length} 条版本` : ''}
          </span>
        }
      >
        <Select value={baseFilter} onValueChange={setBaseFilter}>
          <SelectTrigger
            className='w-40 bg-[var(--bg-surface)]'
            aria-label='按基础币种筛选'
          >
            <SelectValue placeholder='全部基础币种' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部基础币种</SelectItem>
            {currencies.map((item) => (
              <SelectItem key={item.code} value={item.code}>
                {item.code} ({item.symbol})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={quoteFilter} onValueChange={setQuoteFilter}>
          <SelectTrigger
            className='w-40 bg-[var(--bg-surface)]'
            aria-label='按目标币种筛选'
          >
            <SelectValue placeholder='全部目标币种' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部目标币种</SelectItem>
            {currencies.map((item) => (
              <SelectItem key={item.code} value={item.code}>
                {item.code} ({item.symbol})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className='flex h-9 items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3'>
          <Switch
            id='fx-include-cancelled'
            checked={includeCancelled}
            onCheckedChange={setIncludeCancelled}
          />
          <Label
            htmlFor='fx-include-cancelled'
            className='cursor-pointer text-[12.5px] font-medium whitespace-nowrap text-[var(--text-secondary)]'
          >
            显示已作废
          </Label>
        </div>
      </FilterToolbar>

      <QueryContent query={fxQuery}>
        {({ items }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无汇率版本记录'
            emptyDescription='点击右上角「新建汇率版本」发布带生效窗口的精确有理数汇率。'
            footerLeft={<span>精确有理数存储（BigInt 分子/分母）</span>}
            countLabel={`共 ${items.length} 条版本`}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>币种对</TableHead>
                  <TableHead>汇率（小数 / 精确有理数）</TableHead>
                  <TableHead>生效窗口</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className='w-px text-right whitespace-nowrap'>
                    操作
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const formatted = formatRationalDisplay(
                    item.rate_numerator,
                    item.rate_denominator
                  )
                  const status = resolveFxStatus(item, comparisonNowMs)
                  const mutedRow =
                    status === 'EXPIRED' || status === 'CANCELLED'
                  return (
                    <TableRow key={item.id}>
                      <TableCell>
                        <div
                          className={cn(
                            'font-mono-tabular flex items-center gap-2 text-[13.5px] font-semibold whitespace-nowrap',
                            mutedRow
                              ? 'text-[var(--text-secondary)]'
                              : 'text-[var(--text-primary)]'
                          )}
                        >
                          <span>{item.base_currency}</span>
                          <ArrowRight
                            aria-hidden='true'
                            className='size-3.5 text-[var(--text-muted)]'
                          />
                          <span>{item.quote_currency}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className='flex flex-wrap items-center gap-2.5'>
                          <span
                            className={cn(
                              'font-mono-tabular text-[13px] font-medium whitespace-nowrap',
                              mutedRow
                                ? 'text-[var(--text-secondary)]'
                                : 'text-[var(--text-primary)]'
                            )}
                          >
                            1 {item.base_currency} = {formatted.decimal}{' '}
                            {item.quote_currency}
                          </span>
                          <span
                            className={cn(
                              'font-mono-tabular inline-flex items-center rounded-md border px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
                              mutedRow
                                ? 'border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]'
                                : 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-on-soft)]'
                            )}
                          >
                            {item.rate_numerator} / {item.rate_denominator}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className='font-mono-tabular text-[12.5px] whitespace-nowrap text-[var(--text-secondary)]'>
                        <span>{formatDateTime(item.effective_from)}</span>
                        <span className='mx-1.5 text-[var(--text-muted)]'>
                          ~
                        </span>
                        <span>
                          {item.effective_to
                            ? formatDateTime(item.effective_to)
                            : '永久有效'}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className='space-y-0.5'>
                          <StatusBadge domain='fxStatus' value={status} dot />
                          {item.cancelled_at && (
                            <div className='font-mono-tabular text-[11px] whitespace-nowrap text-[var(--text-muted)]'>
                              {formatDateTime(item.cancelled_at)}
                            </div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className='w-px text-right whitespace-nowrap'>
                        {!item.cancelled_at ? (
                          <Button
                            type='button'
                            size='sm'
                            variant='ghost'
                            className='hover-danger-bg h-8 px-2.5 text-[12.5px] font-medium text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                            onClick={() => {
                              setCancelReason('')
                              setCancelling(item)
                            }}
                          >
                            <Ban className='size-3.5' /> 作废
                          </Button>
                        ) : (
                          <span className='font-mono-tabular text-[12.5px] text-[var(--text-muted)]'>
                            —
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </DataTableCard>
        )}
      </QueryContent>

      {createOpen && (
        <CreateFxRateDialog
          open={createOpen}
          onClose={() => onCreateOpenChange?.(false)}
        />
      )}

      <ConfirmDialog
        open={Boolean(cancelling)}
        onOpenChange={(next) => {
          if (!next) {
            setCancelling(null)
            setCancelReason('')
          }
        }}
        title={
          cancelling
            ? `作废汇率 ${cancelling.base_currency} → ${cancelling.quote_currency}`
            : '作废汇率版本'
        }
        desc='作废后该汇率版本不再参与新请求的折算和毛利核算，历史账单不受影响。'
        confirmText='确认作废'
        destructive
        isLoading={cancelMutation.isPending}
        handleConfirm={() => {
          if (cancelling) {
            cancelMutation.mutate({
              id: cancelling.id,
              ...(cancelReason.trim() ? { reason: cancelReason.trim() } : {}),
            })
          }
        }}
      >
        <div className='grid gap-1.5 py-2'>
          <Label htmlFor='fx-cancel-reason'>作废原因（可选）</Label>
          <Input
            id='fx-cancel-reason'
            value={cancelReason}
            onChange={(event) => setCancelReason(event.target.value)}
            placeholder='例如：汇率录入错误 / 切换新季度牌价'
          />
        </div>
      </ConfirmDialog>
    </div>
  )
}
