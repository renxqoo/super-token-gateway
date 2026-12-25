import {
  formatCurrencyAtoms,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { Button } from '@gateway/console-ui/ui/button'
import { type SettlementCurrency } from '@gateway/kernel'
import { CheckCircle2, Clock, X } from 'lucide-react'
import {
  type ChargeRefundResult,
  type OrderRefundResult,
  type PaymentOrder,
} from '@/api/billing'
import { StatusBadge } from '@/components/display/status-badge'

function formatReferralClawbackAtoms(atoms: string): string {
  const value = BigInt(atoms)
  if (value === 0n) return '0 atoms'
  return `${atoms} atoms（按推荐人组织结算币种计）`
}

export function OrderRefundResultBanner({
  order,
  result,
  registry,
  onDismiss,
}: {
  order: PaymentOrder
  result: OrderRefundResult
  registry: CurrencyRegistry
  onDismiss: () => void
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-[12.5px]',
        result.refund_status === 'PENDING'
          ? 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
          : 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
      )}
    >
      <div className='flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1'>
        {result.refund_status === 'PENDING' ? (
          <Clock aria-hidden='true' className='size-4 shrink-0' />
        ) : (
          <CheckCircle2 aria-hidden='true' className='size-4 shrink-0' />
        )}
        <span className='font-semibold'>
          {result.refund_status === 'PENDING'
            ? `订单退款处理中（新状态：${result.order_status}）`
            : `订单退款已完成（新状态：${result.order_status}）`}
        </span>
        {result.refund_status && (
          <StatusBadge
            domain='paymentRefund'
            value={result.refund_status}
            dot
          />
        )}
        <span aria-hidden='true' className='opacity-50'>
          ·
        </span>
        <span className='font-mono-tabular font-medium'>
          扣回主余额 -
          {formatCurrencyAtoms(result.credit_atoms, order.credit_currency, {
            registry,
          })}
        </span>
        <span aria-hidden='true' className='opacity-50'>
          ·
        </span>
        <span className='font-mono-tabular font-medium'>
          赠金追回 -
          {formatCurrencyAtoms(
            result.bonus_clawback_atoms,
            order.credit_currency,
            { registry }
          )}
        </span>
        <span aria-hidden='true' className='opacity-50'>
          ·
        </span>
        <span className='font-mono-tabular font-medium'>
          返佣追回：
          {formatReferralClawbackAtoms(result.referral_clawback_atoms)}
        </span>
        <span aria-hidden='true' className='opacity-50'>
          ·
        </span>
        <span className='font-medium'>
          发票作废：{result.invoice_voided ? '是' : '否'}
        </span>
      </div>
      <Button
        type='button'
        size='icon'
        variant='ghost'
        aria-label='关闭退款结果提示'
        className='size-7 shrink-0 text-current opacity-80 hover:bg-black/5 hover:opacity-100'
        onClick={onDismiss}
      >
        <X className='size-3.5' />
      </Button>
    </div>
  )
}

export function ChargeRefundResultBanner({
  currency,
  result,
  registry,
  onDismiss,
}: {
  currency: SettlementCurrency
  result: ChargeRefundResult
  registry: CurrencyRegistry
  onDismiss: () => void
}) {
  return (
    <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-success-border)] bg-[var(--status-success-bg)] px-4 py-2.5 text-[12.5px] text-[var(--status-success)]'>
      <div className='flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1'>
        <CheckCircle2 aria-hidden='true' className='size-4 shrink-0' />
        <span className='font-semibold'>单笔费用退款成功</span>
        <span aria-hidden='true' className='opacity-50'>
          ·
        </span>
        <span className='font-mono-tabular font-medium'>
          流水 ID：{result.transaction_id}
        </span>
        <span aria-hidden='true' className='opacity-50'>
          ·
        </span>
        <span className='font-mono-tabular font-medium'>
          退回现金{' '}
          {formatCurrencyAtoms(result.cash_refund_atoms, currency, {
            registry,
          })}
        </span>
        <span aria-hidden='true' className='opacity-50'>
          ·
        </span>
        <span className='font-mono-tabular font-medium'>
          退回赠金{' '}
          {formatCurrencyAtoms(result.grant_refund_atoms, currency, {
            registry,
          })}
        </span>
        <span aria-hidden='true' className='opacity-50'>
          ·
        </span>
        <span className='font-mono-tabular font-medium'>
          余额版本 #{result.balance_version}
        </span>
      </div>
      <Button
        type='button'
        size='icon'
        variant='ghost'
        aria-label='关闭单笔冲正提示'
        className='size-7 shrink-0 text-current opacity-80 hover:bg-black/5 hover:opacity-100'
        onClick={onDismiss}
      >
        <X className='size-3.5' />
      </Button>
    </div>
  )
}
