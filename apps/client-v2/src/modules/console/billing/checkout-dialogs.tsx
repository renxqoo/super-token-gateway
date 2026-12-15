'use client';

import { useTranslations } from '../../../lib/i18n';
import type { PayCurrency } from './payment-contract';
import type { StripePreview } from './topup-preview-contract';
import { QuoteFeedback } from './topup-quote-display';
import type { useTopupCheckout } from './use-topup-checkout';
import { Dialog } from '../../../components/ui/dialog';
import { PaymentMethodPicker } from './payment-method-picker';
import { StripeQuoteReview } from './stripe-quote-review';
import { StripeWeChatConfirmation } from './stripe-wechat-confirmation';
interface DialogsProps {
  state: ReturnType<typeof useTopupCheckout>;
  wechatOpen: boolean;
  cryptoOpen: boolean;
  identityError: boolean;
  stripeEnabled: boolean;
  formattedAmount: string;
  trigger: React.RefObject<HTMLButtonElement | null>;
  amountInput: React.RefObject<HTMLInputElement | null>;
  onWeChatDismiss: () => void;
  onWeChatConfirm: (quote: StripePreview) => void;
  onQuoteConfirm: () => void;
  onCryptoOpenChange: (open: boolean) => void;
  onCryptoPay: (currency: PayCurrency) => void;
}

export function CheckoutDialogs(p: DialogsProps) {
  const { preview, stripe, creating, stripeCheckout } = p.state;
  const wechatQuote = preview.wechat.result?.ok ? preview.wechat.result.data : null;
  return (
    <>
      <StripeWeChatConfirmation
        open={p.wechatOpen && !p.identityError && p.stripeEnabled}
        quote={wechatQuote}
        failed={preview.wechat.result?.ok === false || preview.wechat.paused}
        finalFocus={() => resolveFocus(p)}
        busy={creating}
        onDismiss={p.onWeChatDismiss}
        onConfirm={p.onWeChatConfirm}
      />
      {!p.identityError && p.stripeEnabled && !p.wechatOpen && (
        <StripeQuoteReview
          review={stripe.review}
          finalFocus={p.trigger}
          blocked={stripeCheckout.blocked}
          saved={stripe.saved}
          onDismiss={stripe.dismissReview}
          onConfirm={p.onQuoteConfirm}
        />
      )}
      <NetworkDialog {...p} />
    </>
  );
}

function resolveFocus(p: DialogsProps) {
  if (p.trigger.current?.disabled) return p.amountInput.current ?? false;
  return p.trigger.current ?? false;
}

function NetworkDialog(p: DialogsProps) {
  const t = useTranslations('payments');
  const billing = useTranslations('billing');
  const { caps, preview, now, creating } = p.state;
  return (
    <>
      {caps.nowCapabilities.ok &&
        caps.nowCapabilities.data.enabled &&
        !now.capabilityError &&
        !p.identityError && (
          <Dialog
            open={p.cryptoOpen && now.canSubmit}
            onOpenChange={p.onCryptoOpenChange}
            finalFocus={p.trigger}
            title={t('selectNetwork')}
            closeLabel={billing('close')}
            headerBorder={false}
            size="compact"
            className="w-[min(35rem,calc(100vw-24px))]"
          >
            <div className="space-y-4">
              <dl className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <dt className="text-muted-foreground">{t('amount')}</dt>
                <dd className="font-mono-tabular font-semibold">
                  <bdi>{p.formattedAmount}</bdi>
                </dd>
              </dl>
              <PaymentMethodPicker
                options={caps.nowCapabilities.data.paymentOptions}
                defaultCurrency={caps.nowCapabilities.data.defaultPayCurrency}
                defaultUnavailable={preview.nowpayments?.ok === false}
                disabled={creating || !now.canSubmit}
                quoteError={now.quoteError}
                onPay={(selectedCurrency) => {
                  p.onCryptoOpenChange(false);
                  p.onCryptoPay(selectedCurrency);
                }}
              />
              <QuoteFeedback result={preview.nowpayments} paused={preview.nowPaused} />
              <p className="text-xs leading-5 text-muted-foreground">{t('networkHint')}</p>
            </div>
          </Dialog>
        )}
    </>
  );
}
