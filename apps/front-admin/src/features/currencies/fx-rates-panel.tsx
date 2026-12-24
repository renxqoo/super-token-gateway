import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { currenciesApi } from '@/api'
import { AlertCircle, ArrowRight, Ban, Check } from 'lucide-react'
import { toast } from 'sonner'
import { type FxRateVersionView } from '@/api/currencies'
import { describeError } from '@/lib/api-error'
import { formatDateTime, localInputToIso } from '@/lib/datetime'
import { formatCurrencyOptionLabel } from '@/lib/money'
import {
  formatRationalDisplay,
  parsePositiveRationalInput,
} from '@/lib/pricing'
import { cn } from '@/lib/utils'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { StatusBadge } from '@/components/display/status-badge'
import { DataTableCard } from '@/components/page/data-table-card'
import { FilterToolbar } from '@/components/page/filter-toolbar'
import { QueryContent } from '@/components/page/query-content'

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

function CreateFxRateDialog({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { currencies } = useCurrencies()
  const baseOptions = useMemo(
    () => currencies.filter((item) => item.code !== 'POINTS'),
    [currencies]
  )
  const defaultBase =
    baseOptions.find((item) => item.code === 'USD')?.code ??
    baseOptions[0]?.code ??
    'USD'
  const defaultQuote =
    currencies.find((item) => item.code === 'CNY' && item.code !== defaultBase)
      ?.code ??
    currencies.find((item) => item.code !== defaultBase)?.code ??
    'POINTS'

  const [baseCurrency, setBaseCurrency] = useState(defaultBase)
  const [quoteCurrency, setQuoteCurrency] = useState(defaultQuote)
  const [rateInput, setRateInput] = useState('7.25')
  const [effectiveFrom, setEffectiveFrom] = useState('')
  const [effectiveTo, setEffectiveTo] = useState('')
  const [error, setError] = useState<string | null>(null)

  const parsedPreview = useMemo(() => {
    try {
      const rational = parsePositiveRationalInput(rateInput)
      return {
        rational,
        display: formatRationalDisplay(
          rational.numerator,
          rational.denominator
        ),
      }
    } catch {
      return null
    }
  }, [rateInput])

  const mutation = useMutation({
    mutationFn: () => {
      if (baseCurrency === quoteCurrency) {
        throw new Error('基础币种与目标币种不能相同')
      }
      const rational = parsePositiveRationalInput(rateInput)
      const fromIso = effectiveFrom ? localInputToIso(effectiveFrom) : undefined
      const toIso = effectiveTo ? localInputToIso(effectiveTo) : null
      if (effectiveFrom && !fromIso) {
        throw new Error('生效开始时间格式无效')
      }
      if (effectiveTo && !toIso) {
        throw new Error('生效结束时间格式无效')
      }
      return currenciesApi.createFxRate({
        base_currency: baseCurrency,
        quote_currency: quoteCurrency,
        rate_numerator: rational.numerator,
        rate_denominator: rational.denominator,
        ...(fromIso ? { effective_from: fromIso } : {}),
        ...(effectiveTo ? { effective_to: toIso } : {}),
      })
    },
    onSuccess: () => {
      toast.success('新汇率版本已发布并刷新配置纪元')
      void queryClient.invalidateQueries({ queryKey: ['admin-fx-rates'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='flex max-h-[90svh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[540px]'>
        <DialogHeader className='shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-4'>
          <DialogTitle>发布汇率版本</DialogTitle>
          <DialogDescription>
            自动将十进制小数或分数化简为最简精确有理数（BigInt），杜绝结算浮点漂移。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='flex min-h-0 flex-1 flex-col overflow-hidden'
        >
          <div className='flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 py-5'>
            {error && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='fx-base'>基础币种（Base）</Label>
                <Select
                  value={baseCurrency}
                  onValueChange={(value) => {
                    setBaseCurrency(value)
                    if (value === quoteCurrency) {
                      const alt = currencies.find((c) => c.code !== value)
                      if (alt) setQuoteCurrency(alt.code)
                    }
                  }}
                >
                  <SelectTrigger id='fx-base' className='w-full min-w-0'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {baseOptions.map((item) => (
                      <SelectItem key={item.code} value={item.code}>
                        {formatCurrencyOptionLabel(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='fx-quote'>目标币种（Quote）</Label>
                <Select value={quoteCurrency} onValueChange={setQuoteCurrency}>
                  <SelectTrigger id='fx-quote' className='w-full min-w-0'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {currencies
                      .filter((item) => item.code !== baseCurrency)
                      .map((item) => (
                        <SelectItem key={item.code} value={item.code}>
                          {formatCurrencyOptionLabel(item)}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className='space-y-2.5'>
              <div className='flex items-center justify-between gap-2'>
                <Label htmlFor='fx-rate'>
                  汇率值（1 {baseCurrency} = ? {quoteCurrency}，支持小数或分数）
                </Label>
                <span className='font-mono-tabular text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                  例: 7.25 或 29/4
                </span>
              </div>
              <div className='relative flex items-center'>
                <Input
                  id='fx-rate'
                  value={rateInput}
                  onChange={(event) => setRateInput(event.target.value)}
                  placeholder='例如 7.25 或 100/725'
                  className='font-mono-tabular h-10 pr-24 text-[14px] font-semibold'
                  required
                />
                <span className='font-mono-tabular pointer-events-none absolute right-2.5 rounded bg-[var(--bg-surface-muted)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--text-secondary)]'>
                  {quoteCurrency} / {baseCurrency}
                </span>
              </div>
              {parsedPreview ? (
                <div className='flex items-start gap-2.5 rounded-xl border border-[var(--status-success-border)] bg-[var(--status-success-bg)] px-3.5 py-3'>
                  <Check
                    aria-hidden='true'
                    className='mt-0.5 size-4 shrink-0 text-[var(--status-success)]'
                  />
                  <div className='min-w-0 space-y-0.5'>
                    <p className='font-mono-tabular text-[12.5px] font-semibold text-[var(--status-success)]'>
                      解析预览：1 {baseCurrency} ={' '}
                      {parsedPreview.display.decimal} {quoteCurrency}
                      （精确有理数 {parsedPreview.rational.numerator} /{' '}
                      {parsedPreview.rational.denominator}）
                    </p>
                    <p className='font-mono-tabular text-[11.5px] text-[var(--status-success)] opacity-85'>
                      反向参考汇率 {parsedPreview.rational.denominator} /{' '}
                      {parsedPreview.rational.numerator}
                    </p>
                  </div>
                </div>
              ) : (
                <div className='flex items-center gap-2 rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3.5 py-2.5 text-[12px] font-medium text-[var(--status-danger)]'>
                  <AlertCircle aria-hidden='true' className='size-4 shrink-0' />
                  <span>请输入有效的正数小数或分数（如 7.25、100/725）</span>
                </div>
              )}
            </div>

            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid gap-1.5'>
                <Label htmlFor='fx-from'>
                  生效开始时间（可选，留空立即生效）
                </Label>
                <Input
                  id='fx-from'
                  type='datetime-local'
                  value={effectiveFrom}
                  onChange={(event) => setEffectiveFrom(event.target.value)}
                  className='font-mono-tabular'
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='fx-to'>
                  生效结束时间（可选，留空长期有效）
                </Label>
                <Input
                  id='fx-to'
                  type='datetime-local'
                  value={effectiveTo}
                  onChange={(event) => setEffectiveTo(event.target.value)}
                  className='font-mono-tabular'
                />
              </div>
            </div>
          </div>

          <DialogFooter className='shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5 sm:items-center sm:justify-between'>
            <span className='text-[12px] text-[var(--text-muted)]'>
              发布后将自动衔接并替代到期版本
            </span>
            <div className='flex items-center justify-end gap-2'>
              <Button type='button' variant='outline' onClick={onClose}>
                取消
              </Button>
              <Button type='submit' disabled={mutation.isPending}>
                {mutation.isPending ? '发布中…' : '发布汇率版本'}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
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
