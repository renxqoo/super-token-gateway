import type { RefObject } from 'react';
import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { formatMicroCredits } from '../../../lib/credits';
import { useFormattingLocale, useTranslations } from '../../../lib/i18n';
import { formatPaymentAmount } from './payment-values';
import type { StripeQuote } from './stripe-contract';

interface QuoteReviewProps {
  review: {
    original: StripeQuote;
    checkout: { preview: StripeQuote & { checkoutHkdMinor?: string } };
  } | null;
  finalFocus: RefObject<HTMLButtonElement | null>;
  blocked: boolean;
  saved: boolean;
  onDismiss: () => void;
  onConfirm: () => void;
}

export function StripeQuoteReview({
  review,
  finalFocus,
  blocked,
  saved,
  onDismiss,
  onConfirm,
}: QuoteReviewProps) {
  const t = useTranslations('payments');
  const billing = useTranslations('billing');
  return (
    <Dialog
      open={review !== null}
      title={t('confirmPayment')}
      closeLabel={billing('close')}
      headerBorder={false}
      finalFocus={finalFocus}
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
      size="compact"
    >
      {review && (
        <div className="space-y-2">
          {(review.original.payUsdCents !== review.checkout.preview.payUsdCents ||
            review.original.expectedCredits !== review.checkout.preview.expectedCredits) && (
            <del className="block text-sm text-muted-foreground">
              <StripeQuoteSummary quote={review.original} />
            </del>
          )}
          <p className="font-medium">
            <StripeQuoteSummary quote={review.checkout.preview} />
          </p>
          {review.checkout.preview.checkoutHkdMinor && (
            <WeChatPaymentAmount minor={review.checkout.preview.checkoutHkdMinor} />
          )}
          {!saved && (
            <p role="alert" className="text-sm text-destructive">
              {t('storageUnavailable')}
            </p>
          )}
          {blocked && (
            <p role="alert" className="text-sm text-destructive">
              {t('popupBlocked')}
            </p>
          )}
        </div>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button
          variant="ghost"
          onClick={onDismiss}
          className="h-10 rounded-full px-4 text-xs font-medium text-on-surface-variant hover:bg-surface-low hover:text-foreground"
        >
          {billing('cancel')}
        </Button>
        <Button
          onClick={onConfirm}
          className="h-10 rounded-full bg-inverse-surface px-5 text-xs font-semibold text-surface-lowest hover:opacity-90"
        >
          {t('confirmPayment')}
        </Button>
      </div>
    </Dialog>
  );
}

export function WeChatPaymentAmount({ minor }: { minor: string }) {
  const t = useTranslations('payments');
  const locale = useFormattingLocale();
  return (
    <p className="font-medium">
      {t('quote')} <bdi>{formatPaymentAmount(minor, locale, 'hkd')}</bdi>
    </p>
  );
}

export function StripeQuoteSummary({ quote }: { quote: StripeQuote }) {
  const t = useTranslations('payments');
  const locale = useFormattingLocale();
  const micro = BigInt(quote.expectedCredits.replace('.', '')).toString();
  return (
    <bdi>
      {t('previewEstimate', {
        amount: formatPaymentAmount(quote.payUsdCents, locale, 'usd'),
        credits: formatMicroCredits(micro, locale, { trimTrailingZeros: true }),
      })}
    </bdi>
  );
}
