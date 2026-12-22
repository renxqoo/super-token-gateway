import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { currenciesApi } from '@/api'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type CurrencyKind, type CurrencyView } from '@/api/currencies'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { syncCurrencyRegistry } from '@/lib/money'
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

const CURRENCY_CODE_RE = /^[A-Z]{3,8}$/

function CurrencyDialog({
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
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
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
          className='space-y-4'
        >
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
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                placeholder='EUR / JPY / HKD'
                className='font-mono uppercase'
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
                <SelectTrigger id='cur-kind'>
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
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='cur-minor'>法币最小位（minor_digits，0–4）</Label>
              <Input
                id='cur-minor'
                type='number'
                min={0}
                max={4}
                value={minorDigits}
                onChange={(event) => setMinorDigits(event.target.value)}
                required
              />
            </div>
          </div>
          <div className='space-y-2'>
            <div className='flex items-center justify-between rounded-md border px-3 py-2'>
              <div>
                <Label htmlFor='cur-settlement'>允许作为组织结算币种</Label>
                <p className='text-xs text-muted-foreground'>
                  启用后可在注册、组织创建与平台默认币种中选择
                </p>
              </div>
              <Switch
                id='cur-settlement'
                checked={settlementEnabled}
                onCheckedChange={setSettlementEnabled}
              />
            </div>
            <div className='flex items-center justify-between rounded-md border px-3 py-2'>
              <div>
                <Label htmlFor='cur-fiat-pay'>允许法币充值支付</Label>
                <p className='text-xs text-muted-foreground'>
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
          <DialogFooter>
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

export function CurrenciesPanel() {
  const queryClient = useQueryClient()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<CurrencyView | null>(null)
  const [deleting, setDeleting] = useState<CurrencyView | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const currenciesQuery = useQuery({
    queryKey: ['admin-currencies'],
    queryFn: async () => {
      const response = await currenciesApi.listCurrencies()
      if (response.items.length > 0) syncCurrencyRegistry(response.items)
      return response
    },
  })

  const toggleMutation = useMutation({
    mutationFn: ({
      code,
      field,
      value,
    }: {
      code: string
      field: 'settlement_enabled' | 'fiat_payment_enabled'
      value: boolean
    }) => currenciesApi.updateCurrency(code, { [field]: value }),
    onSuccess: () => {
      setActionError(null)
      toast.success('币种状态已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-currencies'] })
    },
    onError: (err) => {
      const message = describeError(err).message
      setActionError(message)
      toast.error(message)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (code: string) => currenciesApi.deleteCurrency(code),
    onSuccess: ({ data }) => {
      setActionError(null)
      toast.success(`币种 ${data.code} 已删除`)
      void queryClient.invalidateQueries({ queryKey: ['admin-currencies'] })
      setDeleting(null)
    },
    onError: (err) => {
      const message = describeError(err).message
      setActionError(message)
      toast.error(message)
      setDeleting(null)
    },
  })

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <p className='text-sm text-muted-foreground'>
          所有币种动态生效于组织钱包、标准价目表、汇率换算与多币种报表汇总。
        </p>
        <Button
          onClick={() => {
            setActionError(null)
            setEditing(null)
            setDialogOpen(true)
          }}
        >
          <Plus className='size-4' /> 新增币种
        </Button>
      </div>

      {actionError && (
        <Alert variant='destructive'>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      <QueryContent query={currenciesQuery}>
        {({ items }) =>
          items.length === 0 ? (
            <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
              暂无币种配置。
            </div>
          ) : (
            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>币种代码 / 名称</TableHead>
                    <TableHead>符号</TableHead>
                    <TableHead>类型</TableHead>
                    <TableHead>精度（atoms / 显示）</TableHead>
                    <TableHead>允许结算</TableHead>
                    <TableHead>法币支付</TableHead>
                    <TableHead>创建时间</TableHead>
                    <TableHead className='text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => (
                    <TableRow key={item.code}>
                      <TableCell>
                        <div className='flex items-center gap-2'>
                          <StatusBadge domain='currency' value={item.code} />
                          <span className='font-medium'>{item.name}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant='outline' className='font-mono'>
                          {item.symbol}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <StatusBadge domain='currencyKind' value={item.kind} />
                      </TableCell>
                      <TableCell className='font-mono text-xs tabular-nums'>
                        {item.decimals} 位 / minor {item.minor_digits}
                      </TableCell>
                      <TableCell>
                        <Switch
                          aria-label={`切换 ${item.code} 结算启用`}
                          checked={item.settlement_enabled}
                          disabled={toggleMutation.isPending}
                          onCheckedChange={(checked) =>
                            toggleMutation.mutate({
                              code: item.code,
                              field: 'settlement_enabled',
                              value: checked,
                            })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <Switch
                          aria-label={`切换 ${item.code} 法币支付启用`}
                          checked={item.fiat_payment_enabled}
                          disabled={
                            item.kind === 'VIRTUAL' || toggleMutation.isPending
                          }
                          onCheckedChange={(checked) =>
                            toggleMutation.mutate({
                              code: item.code,
                              field: 'fiat_payment_enabled',
                              value: checked,
                            })
                          }
                        />
                      </TableCell>
                      <TableCell className='text-xs text-muted-foreground'>
                        {formatDateTime(item.created_at)}
                      </TableCell>
                      <TableCell className='text-right'>
                        <div className='inline-flex items-center gap-1'>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            aria-label={`编辑币种 ${item.code}`}
                            onClick={() => {
                              setActionError(null)
                              setEditing(item)
                              setDialogOpen(true)
                            }}
                          >
                            <Pencil className='size-4' />
                          </Button>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            aria-label={`删除币种 ${item.code}`}
                            onClick={() => setDeleting(item)}
                          >
                            <Trash2 className='size-4 text-destructive' />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )
        }
      </QueryContent>

      {dialogOpen && (
        <CurrencyDialog
          key={editing?.code ?? 'new'}
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          currency={editing}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(next) => !next && setDeleting(null)}
        title={`删除币种 ${deleting?.code ?? ''}`}
        desc='仅未被组织、钱包、定价、汇率或平台设置引用的币种可被删除；若已被引用将返回 409 冲突提示。'
        confirmText='确认删除'
        destructive
        isLoading={deleteMutation.isPending}
        handleConfirm={() => {
          if (deleting) deleteMutation.mutate(deleting.code)
        }}
      />
    </div>
  )
}
