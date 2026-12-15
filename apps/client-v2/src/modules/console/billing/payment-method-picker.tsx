import type { AuthError } from '../../auth';
import { PreviewFailure } from './topup-quote-display';
import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icon';
import type { PayCurrency, PaymentOption } from './payment-contract';

export function PaymentMethodPicker({
  options,
  defaultCurrency,
  defaultUnavailable,
  disabled,
  quoteError,
  onPay,
}: {
  options: PaymentOption[];
  defaultCurrency: PayCurrency;
  defaultUnavailable: boolean;
  disabled: boolean;
  quoteError: { currency: PayCurrency; error: AuthError } | null;
  onPay: (currency: PayCurrency) => void;
}) {
  return (
    <div className="@container/networks space-y-3">
      {Array.from(new Set(options.map((option) => option.asset))).map((asset) => (
        <fieldset key={asset} aria-label={asset} className="min-w-0 space-y-2">
          <legend className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <span
              aria-hidden="true"
              className={`grid size-6 place-items-center rounded-full text-xs font-bold text-white ${asset === 'USDT' ? 'bg-emerald-700' : 'bg-blue-700'}`}
            >
              {asset === 'USDT' ? '₮' : '$'}
            </span>
            {asset}
          </legend>
          <div className="grid gap-2 @min-[24rem]/networks:grid-cols-2">
            {options
              .filter((option) => option.asset === asset)
              .map((option) => {
                const unavailable =
                  disabled || (defaultUnavailable && option.payCurrency === defaultCurrency);
                return (
                  <div key={option.payCurrency} className="space-y-1">
                    <Button
                      variant="outline"
                      className="h-auto min-h-11 w-full justify-between gap-2 whitespace-normal text-start disabled:cursor-not-allowed disabled:border-dashed disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
                      aria-label={`${asset} · ${option.label}`}
                      disabled={unavailable}
                      onClick={() => onPay(option.payCurrency)}
                    >
                      <bdi>{option.label}</bdi>
                      <Icon name={unavailable ? 'lock' : 'arrow-up-right'} />
                    </Button>
                    {quoteError?.currency === option.payCurrency && (
                      <PreviewFailure error={quoteError.error} />
                    )}
                  </div>
                );
              })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
