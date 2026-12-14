import type { ComponentProps } from 'react';
import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { Spinner } from '../../../components/ui/spinner';
import { useTranslations } from '../../../lib/i18n';
import { StripeQuoteSummary, WeChatPaymentAmount } from './stripe-quote-review';
import type { StripePreview } from './topup-preview-contract';

interface ConfirmationProps {
  open: boolean;
  quote: StripePreview | null;
  failed: boolean;
  finalFocus: ComponentProps<typeof Dialog>['finalFocus'];
  busy: boolean;
  onDismiss: () => void;
  onConfirm: (quote: StripePreview) => void;
}

export function StripeWeChatConfirmation({
  open,
  quote,
  failed,
  finalFocus,
  busy,
  onDismiss,
  onConfirm,
}: ConfirmationProps) {
  const t = useTranslations('payments');
  const billing = useTranslations('billing');
  const minor = quote?.checkoutRequest.expected_checkout_amount_minor;
  return (
    <Dialog
      open={open}
      title={t(failed ? 'previewUnavailable' : 'confirmPayment')}
      closeLabel={billing('close')}
      headerBorder={false}
      closeDisabled={busy}
      finalFocus={finalFocus}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) onDismiss();
      }}
      size="compact"
    >
      {!quote && !failed && <Spinner aria-label={t('previewLoading')} />}
      {quote && minor && (
        <div className="space-y-2">
          <WeChatPaymentAmount minor={minor} />
          <p className="text-sm text-muted-foreground">
            <StripeQuoteSummary quote={quote} />
          </p>
          {quote.promotionCodesEnabled && (
            <p className="text-sm text-muted-foreground">{t('previewPromotion')}</p>
          )}
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2 pt-5">
        <Button
          variant="ghost"
          disabled={busy}
          onClick={onDismiss}
          className="h-10 rounded-full px-4 text-xs font-medium text-on-surface-variant hover:bg-surface-low hover:text-foreground"
        >
          {billing('cancel')}
        </Button>
        <Button
          disabled={busy || failed || !minor}
          focusableWhenDisabled
          onClick={() => {
            if (!busy && !failed && quote && minor) onConfirm(quote);
          }}
          className="h-10 rounded-full bg-inverse-surface px-5 text-xs font-semibold text-surface-lowest hover:opacity-90"
        >
          {t('confirmPayment')}
        </Button>
      </div>
    </Dialog>
  );
}
