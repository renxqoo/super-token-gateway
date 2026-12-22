import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { CheckCircle2, History, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import {
  type ChargeRefundResult,
  type OrderRefundResult,
  type PaymentOrder,
  type PaymentOrderStatus,
  type PaymentProvider,
  type PaymentRefundKind,
} from '@/api/billing'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import {
  decimalToAtoms,
  formatCurrencyAtoms,
  formatCurrencyOptionLabel,
  formatFiatCents,
  isValidCurrencyAmount,
  parseFiatToCents,
} from '@/lib/money'
import { createIdempotencyKey, uuidSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { OrderRefundsDialog } from './order-refunds-dialog'

const ORDER_STATUSES: readonly PaymentOrderStatus[] = [
  'PENDING',
  'PAID',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'CHARGEBACK',
  'FAILED',
  'EXPIRED',
]

const PAYMENT_PROVIDERS: readonly PaymentProvider[] = [
  'stripe',
  'alipay',
  'wechat',
  'epay',
]

function createOrderRefundIdempotencyKey(): string {
  return typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : createIdempotencyKey('order_refund')
}

function formatReferralClawbackAtoms(atoms: string): string {
  const value = BigInt(atoms)
  if (value === 0n) return '0 atoms'
  return `${atoms} atoms（按推荐人组织结算币种计）`
}

function OrderRefundDialog({
  order,
  onClose,
  onCompleted,
}: {
  order: PaymentOrder | null
  onClose: () => void
  onCompleted: (order: PaymentOrder, result: OrderRefundResult) => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const remainingCents = order
    ? Math.max(0, order.fiat_amount_cents - order.refunded_fiat_cents)
    : 0
  const minorDigits = order
    ? (registry[order.fiat_currency]?.minor_digits ?? 2)
    : 2
  const divisor = 10 ** minorDigits
  const [fiatAmount, setFiatAmount] = useState(
    (remainingCents / divisor).toFixed(minorDigits)
  )
  const [kind, setKind] = useState<PaymentRefundKind>('REFUND')
  const [reason, setReason] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createOrderRefundIdempotencyKey()
  )
  const [externalRefundId, setExternalRefundId] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!order) throw new Error('未选择订单')
      const cents = parseFiatToCents(fiatAmount, minorDigits)
      if (cents === null || cents > remainingCents) {
        throw new Error(
          `退款金额须在 0.01 至 ${(remainingCents / divisor).toFixed(minorDigits)} ${order.fiat_currency} 之间`
        )
      }
      if (!reason.trim()) throw new Error('请填写退款原因')
      if (idempotencyKey.trim().length < 8) {
        throw new Error('幂等键长度须至少 8 个字符')
      }
      return billingApi.refundOrder(order.id, {
        fiat_cents: cents,
        kind,
        reason: reason.trim(),
        idempotency_key: idempotencyKey.trim(),
        ...(externalRefundId.trim()
          ? { external_refund_id: externalRefundId.trim() }
          : {}),
      })
    },
    onSuccess: ({ data }) => {
      toast.success(
        data.refund_status === 'PENDING'
          ? '订单退款已受理，等待渠道确认（PENDING）'
          : kind === 'CHARGEBACK'
            ? '拒付争议已登记'
            : '订单退款已处理'
      )
      void queryClient.invalidateQueries({ queryKey: ['admin-orders'] })
      if (order) onCompleted(order, data)
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open={Boolean(order)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>订单退款 / 拒付处理</DialogTitle>
          <DialogDescription>
            {order
              ? `订单 ${order.id} · 当前剩余可退 ${formatFiatCents(remainingCents, order.fiat_currency, registry)}`
              : ''}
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
              <Label htmlFor='ref-kind'>处理类型</Label>
              <Select
                value={kind}
                onValueChange={(value) => setKind(value as PaymentRefundKind)}
              >
                <SelectTrigger id='ref-kind'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='REFUND'>退款（REFUND）</SelectItem>
                  <SelectItem value='CHARGEBACK'>拒付（CHARGEBACK）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ref-amount'>
                法币金额（{order?.fiat_currency ?? 'USD'}）
              </Label>
              <Input
                id='ref-amount'
                value={fiatAmount}
                onChange={(event) => setFiatAmount(event.target.value)}
                required
              />
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='ref-reason'>原因说明</Label>
            <Input
              id='ref-reason'
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder='例如：客户申请重复充值退款'
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='ref-idem'>幂等键（idempotency_key）</Label>
            <Input
              id='ref-idem'
              value={idempotencyKey}
              onChange={(event) => setIdempotencyKey(event.target.value)}
              className='font-mono text-xs'
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='ref-ext'>外部渠道退款号（可选）</Label>
            <Input
              id='ref-ext'
              value={externalRefundId}
              onChange={(event) => setExternalRefundId(event.target.value)}
              placeholder='re_...（留空由支付适配层生成）'
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button
              type='submit'
              variant={kind === 'CHARGEBACK' ? 'destructive' : 'default'}
              disabled={mutation.isPending}
            >
              {mutation.isPending ? '提交中…' : '确认执行'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function OrdersTab() {
  const { settlementCurrencies, registry } = useCurrencies()
  const [statusFilter, setStatusFilter] = useState<'all' | PaymentOrderStatus>(
    'all'
  )
  const [providerFilter, setProviderFilter] = useState<'all' | PaymentProvider>(
    'all'
  )
  const [orgFilter, setOrgFilter] = useState('')
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  const currentCursor = cursorStack[cursorStack.length - 1] ?? null

  const [refundOrderTarget, setRefundOrderTarget] =
    useState<PaymentOrder | null>(null)
  const [refundHistoryOrder, setRefundHistoryOrder] =
    useState<PaymentOrder | null>(null)
  const [refundDialogNonce, setRefundDialogNonce] = useState(0)
  const [lastOrderRefund, setLastOrderRefund] = useState<{
    order: PaymentOrder
    result: OrderRefundResult
  } | null>(null)

  const [chargeId, setChargeId] = useState('')
  const [chargeCurrency, setChargeCurrency] =
    useState<SettlementCurrency>('USD')
  const [chargeAmount, setChargeAmount] = useState('')
  const [chargeReason, setChargeReason] = useState('')
  const [chargeIdempotencyKey, setChargeIdempotencyKey] = useState(() =>
    createIdempotencyKey('charge_refund')
  )
  const [chargeError, setChargeError] = useState<string | null>(null)
  const [chargeResult, setChargeResult] = useState<{
    currency: SettlementCurrency
    result: ChargeRefundResult
  } | null>(null)

  const trimmedOrg = orgFilter.trim()
  const orgValid = !trimmedOrg || uuidSchema.safeParse(trimmedOrg).success

  const ordersQuery = useQuery({
    queryKey: [
      'admin-orders',
      statusFilter,
      providerFilter,
      trimmedOrg,
      currentCursor,
    ],
    enabled: orgValid,
    queryFn: () =>
      billingApi.listOrders({
        limit: 50,
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(providerFilter !== 'all' ? { provider: providerFilter } : {}),
        ...(trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  const chargeRefundMutation = useMutation({
    mutationFn: () => {
      if (!uuidSchema.safeParse(chargeId.trim()).success) {
        throw new Error('请填写有效的调用账单 ID（UUID）')
      }
      if (!isValidCurrencyAmount(chargeAmount, chargeCurrency, { registry })) {
        throw new Error(`退款金额格式无效（${chargeCurrency}）`)
      }
      if (!chargeReason.trim()) throw new Error('请填写退款原因')
      if (!chargeIdempotencyKey.trim()) throw new Error('请填写幂等键')
      return billingApi.refundCharge(chargeId.trim(), {
        amount_atoms: decimalToAtoms(chargeAmount, chargeCurrency, {
          registry,
        }),
        reason: chargeReason.trim(),
        idempotency_key: chargeIdempotencyKey.trim(),
      })
    },
    onSuccess: ({ data }) => {
      toast.success('单笔调用费用退款已入账')
      setChargeResult({ currency: chargeCurrency, result: data })
      setChargeError(null)
      setChargeIdempotencyKey(createIdempotencyKey('charge_refund'))
    },
    onError: (err) => setChargeError(describeError(err).message),
  })

  function resetPagination() {
    setCursorStack([null])
  }

  return (
    <div className='space-y-6'>
      {lastOrderRefund && (
        <Alert>
          <CheckCircle2 className='size-4 text-emerald-600' />
          <AlertTitle className='flex flex-wrap items-center gap-2'>
            <span>
              {lastOrderRefund.result.refund_status === 'PENDING'
                ? `订单退款处理中（新状态：${lastOrderRefund.result.order_status}）`
                : `订单退款已完成（新状态：${lastOrderRefund.result.order_status}）`}
            </span>
            {lastOrderRefund.result.refund_status && (
              <StatusBadge
                domain='paymentRefund'
                value={lastOrderRefund.result.refund_status}
              />
            )}
          </AlertTitle>
          <AlertDescription className='space-y-1 text-xs'>
            <p>
              退款单 ID：{lastOrderRefund.result.refund_id} · 外部退款号：
              {lastOrderRefund.result.external_refund_id}
            </p>
            <p>
              扣回主余额：
              {formatCurrencyAtoms(
                lastOrderRefund.result.credit_atoms,
                lastOrderRefund.order.credit_currency,
                { registry }
              )}{' '}
              · 赠金追回：
              {formatCurrencyAtoms(
                lastOrderRefund.result.bonus_clawback_atoms,
                lastOrderRefund.order.credit_currency,
                { registry }
              )}{' '}
              · 返佣追回：
              {formatReferralClawbackAtoms(
                lastOrderRefund.result.referral_clawback_atoms
              )}{' '}
              · 发票作废：{lastOrderRefund.result.invoice_voided ? '是' : '否'}
            </p>
          </AlertDescription>
        </Alert>
      )}

      <SectionCard
        title='支付订单列表'
        description='按状态、支付渠道与组织 ID 筛选，支持 Keyset 分页浏览。'
      >
        <div className='flex flex-wrap items-center gap-3'>
          <Select
            value={statusFilter}
            onValueChange={(value) => {
              setStatusFilter(value as 'all' | PaymentOrderStatus)
              resetPagination()
            }}
          >
            <SelectTrigger className='w-44'>
              <SelectValue placeholder='订单状态' />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='all'>全部状态</SelectItem>
              {ORDER_STATUSES.map((status) => (
                <SelectItem key={status} value={status}>
                  {status}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={providerFilter}
            onValueChange={(value) => {
              setProviderFilter(value as 'all' | PaymentProvider)
              resetPagination()
            }}
          >
            <SelectTrigger className='w-40'>
              <SelectValue placeholder='支付渠道' />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='all'>全部渠道</SelectItem>
              {PAYMENT_PROVIDERS.map((provider) => (
                <SelectItem key={provider} value={provider}>
                  {provider}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Input
            value={orgFilter}
            onChange={(event) => {
              setOrgFilter(event.target.value)
              resetPagination()
            }}
            placeholder='按组织 UUID 筛选…'
            className='max-w-xs font-mono text-xs'
          />
          {!orgValid && (
            <span className='text-xs text-destructive'>
              请输入完整有效的组织 UUID
            </span>
          )}
        </div>

        {!orgValid ? (
          <div className='rounded-md border border-dashed p-8 text-center text-sm text-destructive'>
            请修正无效的组织 UUID 筛选条件后再查询支付订单。
          </div>
        ) : (
          <QueryContent query={ordersQuery}>
            {({ items, next_cursor }) => (
              <div className='space-y-3'>
                {items.length === 0 ? (
                  <div className='rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground'>
                    暂无匹配的支付订单。
                  </div>
                ) : (
                  <div className='overflow-x-auto rounded-md border'>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>订单 ID / 组织</TableHead>
                          <TableHead>类型 / 渠道</TableHead>
                          <TableHead>法币金额 / 已退</TableHead>
                          <TableHead>入账额度</TableHead>
                          <TableHead>状态</TableHead>
                          <TableHead>时间</TableHead>
                          <TableHead className='text-right'>操作</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {items.map((order) => {
                          const refundable =
                            (order.status === 'PAID' ||
                              order.status === 'PARTIALLY_REFUNDED') &&
                            order.fiat_amount_cents > order.refunded_fiat_cents
                          return (
                            <TableRow key={order.id}>
                              <TableCell className='space-y-1'>
                                <CopyableText value={order.id} />
                                <div className='text-xs text-muted-foreground'>
                                  组织：
                                  <CopyableText value={order.organization_id} />
                                </div>
                              </TableCell>
                              <TableCell className='space-y-1'>
                                <StatusBadge
                                  domain='paymentOrderKind'
                                  value={order.kind}
                                />
                                <div>
                                  <Badge
                                    variant='outline'
                                    className='font-mono text-[11px]'
                                  >
                                    {order.provider}
                                  </Badge>
                                </div>
                              </TableCell>
                              <TableCell className='text-sm tabular-nums'>
                                <div className='font-medium'>
                                  {formatFiatCents(
                                    order.fiat_amount_cents,
                                    order.fiat_currency,
                                    registry
                                  )}
                                </div>
                                {order.refunded_fiat_cents > 0 && (
                                  <div className='text-xs text-muted-foreground'>
                                    已退{' '}
                                    {formatFiatCents(
                                      order.refunded_fiat_cents,
                                      order.fiat_currency,
                                      registry
                                    )}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className='text-sm'>
                                <Amount
                                  atoms={order.credit_atoms}
                                  currency={order.credit_currency}
                                  registry={registry}
                                />
                                {BigInt(order.bonus_atoms) > 0n && (
                                  <div className='text-xs text-muted-foreground'>
                                    赠金 +
                                    {formatCurrencyAtoms(
                                      order.bonus_atoms,
                                      order.credit_currency,
                                      { registry }
                                    )}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell>
                                <StatusBadge
                                  domain='paymentOrder'
                                  value={order.status}
                                />
                              </TableCell>
                              <TableCell className='text-xs text-muted-foreground'>
                                <div>
                                  创建：{formatDateTime(order.created_at)}
                                </div>
                                {order.paid_at && (
                                  <div>
                                    支付：{formatDateTime(order.paid_at)}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className='text-right'>
                                <div className='inline-flex flex-wrap justify-end gap-1'>
                                  {(order.refunded_fiat_cents > 0 ||
                                    order.status === 'REFUNDED' ||
                                    order.status === 'PARTIALLY_REFUNDED' ||
                                    order.status === 'CHARGEBACK') && (
                                    <Button
                                      type='button'
                                      size='sm'
                                      variant='ghost'
                                      onClick={() =>
                                        setRefundHistoryOrder(order)
                                      }
                                    >
                                      <History className='size-3.5' /> 退款流水
                                    </Button>
                                  )}
                                  {refundable ? (
                                    <Button
                                      type='button'
                                      size='sm'
                                      variant='outline'
                                      onClick={() => {
                                        setRefundDialogNonce((prev) => prev + 1)
                                        setRefundOrderTarget(order)
                                      }}
                                    >
                                      <RotateCcw className='size-3.5' /> 退款 /
                                      拒付
                                    </Button>
                                  ) : order.refunded_fiat_cents === 0 ? (
                                    <span className='text-xs text-muted-foreground'>
                                      —
                                    </span>
                                  ) : null}
                                </div>
                              </TableCell>
                            </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}

                <div className='flex items-center justify-between'>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    disabled={cursorStack.length <= 1}
                    onClick={() =>
                      setCursorStack((prev) =>
                        prev.length > 1 ? prev.slice(0, -1) : prev
                      )
                    }
                  >
                    上一页
                  </Button>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    disabled={!next_cursor}
                    onClick={() => {
                      if (next_cursor) {
                        setCursorStack((prev) => [...prev, next_cursor])
                      }
                    }}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            )}
          </QueryContent>
        )}
      </SectionCard>

      <SectionCard
        title='单笔调用费用退款（CHARGE_REFUND）'
        description='按调用扣费记录 ID 退还现金与赠金，受幂等键保护，防止重复入账。'
      >
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setChargeError(null)
            chargeRefundMutation.mutate()
          }}
          className='space-y-4'
        >
          {chargeError && (
            <Alert variant='destructive'>
              <AlertDescription>{chargeError}</AlertDescription>
            </Alert>
          )}
          {chargeResult && (
            <Alert>
              <CheckCircle2 className='size-4 text-emerald-600' />
              <AlertTitle>单笔费用退款成功</AlertTitle>
              <AlertDescription className='text-xs'>
                流水 ID：{chargeResult.result.transaction_id} · 退回现金：
                {formatCurrencyAtoms(
                  chargeResult.result.cash_refund_atoms,
                  chargeResult.currency,
                  { registry }
                )}{' '}
                · 退回赠金：
                {formatCurrencyAtoms(
                  chargeResult.result.grant_refund_atoms,
                  chargeResult.currency,
                  { registry }
                )}{' '}
                · 余额版本：{chargeResult.result.balance_version}
              </AlertDescription>
            </Alert>
          )}
          <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
            <div className='grid gap-1.5 lg:col-span-2'>
              <Label htmlFor='cr-id'>调用账单 ID（charge_id UUID）</Label>
              <Input
                id='cr-id'
                value={chargeId}
                onChange={(event) => setChargeId(event.target.value)}
                placeholder='0194... UUID'
                className='font-mono text-xs'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='cr-currency'>组织结算币种</Label>
              <Select
                value={chargeCurrency}
                onValueChange={(value) =>
                  setChargeCurrency(value as SettlementCurrency)
                }
              >
                <SelectTrigger id='cr-currency'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {settlementCurrencies.map((item) => (
                    <SelectItem key={item.code} value={item.code}>
                      {formatCurrencyOptionLabel(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='cr-amount'>退款金额（{chargeCurrency}）</Label>
              <Input
                id='cr-amount'
                value={chargeAmount}
                onChange={(event) => setChargeAmount(event.target.value)}
                placeholder='例如 1.25'
                required
              />
            </div>
            <div className='grid gap-1.5 lg:col-span-2'>
              <Label htmlFor='cr-reason'>退款原因</Label>
              <Input
                id='cr-reason'
                value={chargeReason}
                onChange={(event) => setChargeReason(event.target.value)}
                placeholder='上游异常输出补偿退款'
                required
              />
            </div>
            <div className='grid gap-1.5 lg:col-span-2'>
              <Label htmlFor='cr-idem'>幂等键（idempotency_key）</Label>
              <Input
                id='cr-idem'
                value={chargeIdempotencyKey}
                onChange={(event) =>
                  setChargeIdempotencyKey(event.target.value)
                }
                className='font-mono text-xs'
                required
              />
            </div>
          </div>
          <div className='flex justify-end'>
            <Button type='submit' disabled={chargeRefundMutation.isPending}>
              {chargeRefundMutation.isPending ? '处理中…' : '执行单笔调用退款'}
            </Button>
          </div>
        </form>
      </SectionCard>

      {refundOrderTarget && (
        <OrderRefundDialog
          key={`${refundOrderTarget.id}-${refundDialogNonce}`}
          order={refundOrderTarget}
          onClose={() => setRefundOrderTarget(null)}
          onCompleted={(order, result) => setLastOrderRefund({ order, result })}
        />
      )}

      <OrderRefundsDialog
        order={refundHistoryOrder}
        onClose={() => setRefundHistoryOrder(null)}
      />
    </div>
  )
}
