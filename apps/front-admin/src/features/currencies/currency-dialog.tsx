import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { currenciesApi } from '@/api'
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
import { Switch } from '@gateway/console-ui/ui/switch'
import { toast } from 'sonner'
import { type CurrencyKind, type CurrencyView } from '@/api/currencies'
import { describeError } from '@/lib/api-error'

const CURRENCY_CODE_RE = /^[A-Z]{3,8}$/

export function CurrencyDialog({
  open,
  onClose,
  currency,
}: {
  open: boolean
  onClose: () => void
  currency: CurrencyView | null
}) {
  const isEdit = Boolean(currency)
  const queryClient = useQueryClient()
  const [code, setCode] = useState(currency?.code ?? '')
  const [name, setName] = useState(currency?.name ?? '')
  const [symbol, setSymbol] = useState(currency?.symbol ?? '')
  const [kind, setKind] = useState<CurrencyKind>(currency?.kind ?? 'FIAT')
  const [decimals, setDecimals] = useState(String(currency?.decimals ?? 9))
  const [minorDigits, setMinorDigits] = useState(
    String(currency?.minor_digits ?? 2)
  )
  const [settlementEnabled, setSettlementEnabled] = useState(
    currency?.settlement_enabled ?? true
  )
  const [fiatPaymentEnabled, setFiatPaymentEnabled] = useState(
    currency?.fiat_payment_enabled ?? false
  )
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      const trimmedName = name.trim()
      const trimmedSymbol = symbol.trim()
      const dec = Number(decimals)
      const minor = Number(minorDigits)
      if (!trimmedName) throw new Error('请填写币种名称')
      if (!trimmedSymbol) throw new Error('请填写币种符号')
      if (!Number.isInteger(dec) || dec < 0 || dec > 9) {
        throw new Error('原子精度（decimals）必须为 0–9 整数')
      }
      if (!Number.isInteger(minor) || minor < 0 || minor > 4) {
        throw new Error('最小显示位数（minor_digits）必须为 0–4 整数')
      }
      if (minor > dec) {
        throw new Error('最小显示位数不可大于原子精度')
      }
      const effectiveFiatPayment =
        kind === 'VIRTUAL' ? false : fiatPaymentEnabled
      if (currency) {
        return currenciesApi.updateCurrency(currency.code, {
          name: trimmedName,
          symbol: trimmedSymbol,
          ...(dec !== currency.decimals ? { decimals: dec } : {}),
          ...(minor !== currency.minor_digits ? { minor_digits: minor } : {}),
          settlement_enabled: settlementEnabled,
          fiat_payment_enabled: effectiveFiatPayment,
        })
      }
      const normalizedCode = code.trim().toUpperCase()
      if (!CURRENCY_CODE_RE.test(normalizedCode)) {
        throw new Error('币种代码必须为 3–8 位大写字母（例如 EUR、JPY、HKD）')
      }
      return currenciesApi.createCurrency({
        code: normalizedCode,
        name: trimmedName,
        symbol: trimmedSymbol,
        decimals: dec,
        minor_digits: minor,
        kind,
        settlement_enabled: settlementEnabled,
        fiat_payment_enabled: effectiveFiatPayment,
      })
    },
    onSuccess: () => {
      toast.success(isEdit ? '币种配置已更新' : '新币种已创建并广播配置纪元')
      void queryClient.invalidateQueries({ queryKey: ['admin-currencies'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='flex max-h-[90svh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[540px]'>
        <DialogHeader className='shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-4'>
          <DialogTitle>
            {isEdit ? `编辑币种：${currency?.code}` : '新增币种'}
          </DialogTitle>
          <DialogDescription>
            管理币种符号、原子精度、最小显示位数、结算开关与法币支付可用性。已被钱包、订单、发票或定价引用的币种不可修改原子精度（decimals）与最小显示位数（minor_digits）。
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
              <div className='grid gap-1.5'>
                <Label htmlFor='cur-code'>币种代码（code）</Label>
                <Input
                  id='cur-code'
                  value={code}
                  disabled={isEdit}
                  onChange={(event) =>
                    setCode(event.target.value.toUpperCase())
                  }
                  placeholder='EUR / JPY / HKD'
                  className='font-mono-tabular uppercase'
                  required
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='cur-kind'>币种类型</Label>
                <Select
                  value={kind}
                  disabled={isEdit}
                  onValueChange={(value) => {
                    const next = value as CurrencyKind
                    setKind(next)
                    if (next === 'VIRTUAL') {
                      setFiatPaymentEnabled(false)
                      if (!isEdit) setDecimals('6')
                    } else if (!isEdit) {
                      setDecimals('9')
                    }
                  }}
                >
                  <SelectTrigger id='cur-kind' className='w-full min-w-0'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='FIAT'>法币（FIAT）</SelectItem>
                    <SelectItem value='VIRTUAL'>虚拟积分（VIRTUAL）</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid gap-1.5'>
                <Label htmlFor='cur-name'>币种名称</Label>
                <Input
                  id='cur-name'
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder='Euro / 人民币'
                  required
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='cur-symbol'>货币符号</Label>
                <Input
                  id='cur-symbol'
                  value={symbol}
                  onChange={(event) => setSymbol(event.target.value)}
                  placeholder='€ / ¥ / pts'
                  className='font-mono-tabular'
                  required
                />
              </div>
            </div>
            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid gap-1.5'>
                <Label htmlFor='cur-decimals'>原子精度（decimals，0–9）</Label>
                <Input
                  id='cur-decimals'
                  type='number'
                  min={0}
                  max={9}
                  value={decimals}
                  onChange={(event) => setDecimals(event.target.value)}
                  className='font-mono-tabular'
                  required
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='cur-minor'>
                  法币最小位（minor_digits，0–4）
                </Label>
                <Input
                  id='cur-minor'
                  type='number'
                  min={0}
                  max={4}
                  value={minorDigits}
                  onChange={(event) => setMinorDigits(event.target.value)}
                  className='font-mono-tabular'
                  required
                />
              </div>
            </div>
            <div className='space-y-2.5'>
              <div className='flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-3'>
                <div className='min-w-0'>
                  <Label
                    htmlFor='cur-settlement'
                    className='text-[13px] font-semibold text-[var(--text-primary)]'
                  >
                    允许作为组织结算币种
                  </Label>
                  <p className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
                    启用后可在注册、组织创建与平台默认币种中选择
                  </p>
                </div>
                <Switch
                  id='cur-settlement'
                  checked={settlementEnabled}
                  onCheckedChange={setSettlementEnabled}
                />
              </div>
              <div className='flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-3'>
                <div className='min-w-0'>
                  <Label
                    htmlFor='cur-fiat-pay'
                    className='text-[13px] font-semibold text-[var(--text-primary)]'
                  >
                    允许法币充值支付
                  </Label>
                  <p className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
                    仅法币（FIAT）可开启；虚拟积分不可作为法币支付币种
                  </p>
                </div>
                <Switch
                  id='cur-fiat-pay'
                  disabled={kind === 'VIRTUAL'}
                  checked={kind === 'VIRTUAL' ? false : fiatPaymentEnabled}
                  onCheckedChange={setFiatPaymentEnabled}
                />
              </div>
            </div>
          </div>
          <DialogFooter className='shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存币种'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
