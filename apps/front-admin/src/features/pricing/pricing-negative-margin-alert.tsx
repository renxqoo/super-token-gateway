import { AlertTriangle } from 'lucide-react'
import { formatCurrencyAtoms, type CurrencyRegistry } from '@/lib/money'
import { type NegativeMarginDetails } from '@/lib/pricing'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'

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
    <Alert variant='destructive'>
      <AlertTriangle className='size-4' />
      <AlertTitle>检测到负毛利定价（422 negative_margin_detected）</AlertTitle>
      <AlertDescription className='mt-2 space-y-2 text-xs'>
        <div className='grid gap-1 sm:grid-cols-3'>
          <div>
            客户试算费用：
            <span className='font-mono font-semibold'>
              {formatCurrencyAtoms(
                details.customer_atoms,
                details.customer_currency,
                { registry }
              )}
            </span>
          </div>
          <div>
            上游成本：
            <span className='font-mono font-semibold'>
              {formatCurrencyAtoms(
                details.supplier_atoms,
                details.supplier_currency,
                { registry }
              )}
            </span>
            {details.normalized_supplier_atoms &&
              details.supplier_currency !== details.customer_currency && (
                <span>
                  {' '}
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
          <div>
            预计毛利：
            <span className='font-mono font-semibold'>
              {details.gross_margin_atoms
                ? formatCurrencyAtoms(
                    details.gross_margin_atoms,
                    details.customer_currency,
                    { showSign: true, registry }
                  )
                : '—'}
              {details.margin_bps
                ? ` (${(Number(details.margin_bps) / 100).toFixed(2)}%)`
                : ''}
            </span>
          </div>
        </div>
        <div className='flex items-center gap-2 pt-1'>
          <Checkbox
            id='pv-confirm-neg-margin'
            checked={confirmed}
            onCheckedChange={(checked) => onConfirmedChange(checked === true)}
          />
          <Label
            htmlFor='pv-confirm-neg-margin'
            className='cursor-pointer text-xs font-medium'
          >
            我已知晓该定价低于上游成本（负毛利），仍需强制发布
          </Label>
        </div>
      </AlertDescription>
    </Alert>
  )
}
