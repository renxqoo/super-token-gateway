import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { currenciesApi } from '@/api'
import { localInputToIso } from '@gateway/console-ui/lib/datetime'
import { formatCurrencyOptionLabel } from '@gateway/console-ui/lib/money'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { AlertCircle, Check } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api-error'
import {
  formatRationalDisplay,
  parsePositiveRationalInput,
} from '@/lib/pricing'
import { useCurrencies } from '@/hooks/use-currencies'

export function CreateFxRateDialog({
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
                  step={1}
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
                  step={1}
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
