import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { currenciesApi } from '@/api'
import { ArrowRight, Ban, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { type FxRateVersionView } from '@/api/currencies'
import { describeError } from '@/lib/api-error'
import { formatDateTime, localInputToIso } from '@/lib/datetime'
import { formatCurrencyOptionLabel } from '@/lib/money'
import {
  formatRationalDisplay,
  parsePositiveRationalInput,
} from '@/lib/pricing'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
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
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>发布汇率版本</DialogTitle>
          <DialogDescription>
            输入小数（如 7.25）或精确分数（如
            100/725），系统自动归约为精确有理数存储（1 基础币种 = 汇率 ×
            目标币种）。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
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
                <SelectTrigger id='fx-base'>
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
            <div className='grid gap-1.5'>
              <Label htmlFor='fx-quote'>目标币种（Quote）</Label>
              <Select value={quoteCurrency} onValueChange={setQuoteCurrency}>
                <SelectTrigger id='fx-quote'>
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
          <div className='grid gap-1.5'>
            <Label htmlFor='fx-rate'>
              汇率值（1 {baseCurrency} = ? {quoteCurrency}，支持小数或分数）
            </Label>
            <Input
              id='fx-rate'
              value={rateInput}
              onChange={(event) => setRateInput(event.target.value)}
              placeholder='例如 7.25 或 100/725'
              className='font-mono'
              required
            />
            {parsedPreview ? (
              <p className='text-xs text-muted-foreground'>
                解析预览：1 {baseCurrency} ={' '}
                <span className='font-mono font-medium text-foreground'>
                  {parsedPreview.display.decimal}
                </span>{' '}
                {quoteCurrency}（精确有理数{' '}
                <span className='font-mono'>
                  {parsedPreview.rational.numerator} /{' '}
                  {parsedPreview.rational.denominator}
                </span>
                ）
              </p>
            ) : (
              <p className='text-xs text-destructive'>
                请输入有效的正数小数或分数（如 7.25、100/725）
              </p>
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
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='fx-to'>生效结束时间（可选，留空长期有效）</Label>
              <Input
                id='fx-to'
                type='datetime-local'
                value={effectiveTo}
                onChange={(event) => setEffectiveTo(event.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '发布中…' : '发布汇率版本'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function FxRatesPanel() {
  const queryClient = useQueryClient()
  const { currencies } = useCurrencies()
  const [baseFilter, setBaseFilter] = useState('all')
  const [quoteFilter, setQuoteFilter] = useState('all')
  const [includeCancelled, setIncludeCancelled] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [cancelling, setCancelling] = useState<FxRateVersionView | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [nowMs] = useState(() => Date.now())

  const fxQuery = useQuery({
    queryKey: ['admin-fx-rates', baseFilter, quoteFilter, includeCancelled],
    queryFn: () =>
      currenciesApi.listFxRates({
        ...(baseFilter !== 'all' ? { base_currency: baseFilter } : {}),
        ...(quoteFilter !== 'all' ? { quote_currency: quoteFilter } : {}),
        include_cancelled: includeCancelled,
      }),
  })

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
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex flex-wrap items-center gap-3'>
          <Select value={baseFilter} onValueChange={setBaseFilter}>
            <SelectTrigger className='w-40' aria-label='按基础币种筛选'>
              <SelectValue placeholder='基础币种' />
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
            <SelectTrigger className='w-40' aria-label='按目标币种筛选'>
              <SelectValue placeholder='目标币种' />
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

          <div className='flex items-center gap-2'>
            <Switch
              id='fx-include-cancelled'
              checked={includeCancelled}
              onCheckedChange={setIncludeCancelled}
            />
            <Label
              htmlFor='fx-include-cancelled'
              className='text-sm text-muted-foreground'
            >
              显示已作废
            </Label>
          </div>
        </div>

        <Button onClick={() => setCreateOpen(true)}>
          <Plus className='size-4' /> 新建汇率版本
        </Button>
      </div>

      <QueryContent query={fxQuery}>
        {({ items }) =>
          items.length === 0 ? (
            <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
              暂无汇率版本记录。
            </div>
          ) : (
            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>币种对</TableHead>
                    <TableHead>汇率（小数 / 精确有理数）</TableHead>
                    <TableHead>生效窗口</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead className='text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => {
                    const formatted = formatRationalDisplay(
                      item.rate_numerator,
                      item.rate_denominator
                    )
                    const status = resolveFxStatus(item, nowMs)
                    return (
                      <TableRow key={item.id}>
                        <TableCell>
                          <div className='flex items-center gap-1.5 font-mono text-xs font-semibold'>
                            <StatusBadge
                              domain='currency'
                              value={item.base_currency}
                            />
                            <ArrowRight className='size-3.5 text-muted-foreground' />
                            <StatusBadge
                              domain='currency'
                              value={item.quote_currency}
                            />
                          </div>
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          <div className='font-semibold'>
                            1 {item.base_currency} = {formatted.decimal}{' '}
                            {item.quote_currency}
                          </div>
                          <Badge
                            variant='outline'
                            className='mt-1 font-mono text-[10px]'
                          >
                            {item.rate_numerator} / {item.rate_denominator}
                          </Badge>
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          <div>起：{formatDateTime(item.effective_from)}</div>
                          <div>
                            止：
                            {item.effective_to
                              ? formatDateTime(item.effective_to)
                              : '长期有效'}
                          </div>
                        </TableCell>
                        <TableCell>
                          <StatusBadge domain='fxStatus' value={status} />
                          {item.cancelled_at && (
                            <div className='mt-1 text-[11px] text-muted-foreground'>
                              {formatDateTime(item.cancelled_at)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className='text-right'>
                          {!item.cancelled_at ? (
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              onClick={() => {
                                setCancelReason('')
                                setCancelling(item)
                              }}
                            >
                              <Ban className='size-3.5' /> 作废
                            </Button>
                          ) : (
                            <span className='text-xs text-muted-foreground'>
                              —
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )
        }
      </QueryContent>

      {createOpen && (
        <CreateFxRateDialog
          open={createOpen}
          onClose={() => setCreateOpen(false)}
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
