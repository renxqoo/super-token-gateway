import {
  formatCurrencyAtoms,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { Checkbox } from '@gateway/console-ui/ui/checkbox'
import { Label } from '@gateway/console-ui/ui/label'
import { AlertTriangle } from 'lucide-react'
import { type NegativeMarginDetails } from '@/lib/pricing'

type Props = {
  details: NegativeMarginDetails
  confirmed: boolean
  registry: CurrencyRegistry
  onConfirmedChange: (checked: boolean) => void
}

export function PricingNegativeMarginAlert({
  details,
  confirmed,
  registry,
  onConfirmedChange,
}: Props) {
  return (
    <div
      role='alert'
      className='space-y-3 rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-4'
    >
      <div className='flex items-center gap-2 text-[13px] font-bold text-[var(--status-danger)]'>
        <AlertTriangle aria-hidden='true' className='size-4 shrink-0' />
        <span>检测到负毛利定价（422 negative_margin_detected）</span>
      </div>

      <div className='grid gap-2 text-[12px] text-[var(--text-primary)] sm:grid-cols-3'>
        <div className='rounded-lg border border-[var(--status-danger-border)]/70 bg-[var(--bg-surface)]/80 px-3 py-2'>
          <div className='text-[11px] text-[var(--text-muted)]'>
            客户试算费用
          </div>
          <div className='font-mono-tabular mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]'>
            {formatCurrencyAtoms(
              details.customer_atoms,
              details.customer_currency,
              { registry }
            )}
          </div>
        </div>
        <div className='rounded-lg border border-[var(--status-danger-border)]/70 bg-[var(--bg-surface)]/80 px-3 py-2'>
          <div className='text-[11px] text-[var(--text-muted)]'>上游成本</div>
          <div className='font-mono-tabular mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]'>
            {formatCurrencyAtoms(
              details.supplier_atoms,
              details.supplier_currency,
              { registry }
            )}
            {details.normalized_supplier_atoms &&
              details.supplier_currency !== details.customer_currency && (
                <span className='ml-1 text-[11px] font-normal text-[var(--text-muted)]'>
                  (≈{' '}
                  {formatCurrencyAtoms(
                    details.normalized_supplier_atoms,
                    details.customer_currency,
                    { registry }
                  )}
                  )
                </span>
              )}
          </div>
        </div>
        <div className='rounded-lg border border-[var(--status-danger-border)]/70 bg-[var(--bg-surface)]/80 px-3 py-2'>
          <div className='text-[11px] text-[var(--text-muted)]'>预计毛利</div>
          <div className='font-mono-tabular mt-0.5 text-[13px] font-bold text-[var(--status-danger)]'>
            {details.gross_margin_atoms
              ? formatCurrencyAtoms(
                  details.gross_margin_atoms,
                  details.customer_currency,
                  { showSign: true, registry }
                )
              : '—'}
            {details.margin_bps && (
              <span className='ml-1 text-[11px] font-semibold'>
                ({(Number(details.margin_bps) / 100).toFixed(2)}%)
              </span>
            )}
          </div>
        </div>
      </div>

      <div className='flex items-center gap-2 pt-0.5'>
        <Checkbox
          id='pv-confirm-neg-margin'
          checked={confirmed}
          onCheckedChange={(checked) => onConfirmedChange(checked === true)}
        />
        <Label
          htmlFor='pv-confirm-neg-margin'
          className='cursor-pointer text-[12.5px] font-semibold text-[var(--status-danger)]'
        >
          我已知晓该定价低于上游成本（负毛利），仍需强制发布
        </Label>
      </div>
    </div>
  )
}
