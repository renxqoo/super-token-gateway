'use client';

import { useId, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react';
import { Card } from '../../../components/ui/card';
import { CheckoutDialogs } from './checkout-dialogs';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { hasExcessMoneyPrecision } from '../../../lib/parse-money-cents';
import { useAccountQueryScope } from '../../../lib/query';
import { ConsoleNotice } from '../index';
import type { PayCurrency } from './payment-contract';
import { PaymentError } from './payment-error';
import { TopupFeedback, RecoveryActions } from './topup-feedback';
import { PaymentProgress } from './payment-progress';
import { PaymentReturnPrompt } from './payment-return-prompt';
import { paymentNetworkLabel, formatPaymentAmount, trustedCheckoutUrl } from './payment-values';
import { StripeQueryError } from './stripe-ui-error';
import type { StripePreview } from './topup-preview-contract';
import { PreviewFailure, QuoteFeedback } from './topup-quote-display';
import { TopupReadErrors } from './topup-read-errors';
import { AmountInput, PresetRow } from './topup-controls';
import { PaymentMethodList, type PaymentMethod } from './payment-method-list';
import {
  deriveCheckoutView,
  useTopupCheckout,
  type PaymentTopupPanelProps,
} from './use-topup-checkout';

const subscribe = () => () => {};

export function PaymentTopupPanel(props: PaymentTopupPanelProps) {
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return ready ? <ReadyTopup {...props} /> : null;
}

function StripeFeedbackAlerts({ state }: { state: ReturnType<typeof useTopupCheckout> }) {
  const t = useTranslations('payments');
  const { stripe, stripeCheckout } = state;
  const createError = stripe.error && stripe.error !== stripe.capabilityError ? stripe.error : null;
  const isNetworkError =
    createError !== null &&
    stripe.errorOrigin === 'create' &&
    ['network', 'timeout', 'invalid-response'].includes(createError.kind);
  return (
    <>
      {createError &&
        (isNetworkError ? (
          <StripeQueryError error={createError} />
        ) : (
          <PaymentError error={createError} />
        ))}
      {!stripe.saved && !stripe.review && <ConsoleNotice title={t('storageUnavailable')} />}
      {stripeCheckout.failure && !stripe.review && (
        <ConsoleNotice title={t(stripeCheckout.failure)} />
      )}
    </>
  );
}

interface FormBodyProps {
  s: ReturnType<typeof useTopupCheckout>;
  view: ReturnType<typeof deriveCheckoutView>;
  inputId: string;
  amountInput: React.RefObject<HTMLInputElement | null>;
  onSelectPreset: (preset: string) => void;
  onInputChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onFocus: () => void;
  onBlur: () => void;
  onResumeNow: () => void;
}

function TopupFormBody(p: FormBodyProps) {
  const { s, view } = p;
  return (
    <>
      <PresetRow
        cents={s.custom ? null : s.cents}
        disabled={s.creating}
        onSelect={p.onSelectPreset}
      />
      <AmountInput
        id={p.inputId}
        value={s.money.value}
        disabled={s.creating}
        invalid={view.invalid}
        amountError={view.amountError}
        previewStatus={
          view.quoteError ? (
            <PreviewFailure error={view.quoteError} preferLocalizedMessage />
          ) : (
            <QuoteFeedback result={null} paused={view.paused} />
          )
        }
        inputRef={p.amountInput}
        onChange={p.onInputChange}
        onFocus={p.onFocus}
        onBlur={p.onBlur}
      />
      <div className="mt-4 empty:hidden">
        <StripeFeedbackAlerts state={s} />
        <TopupFeedback form={s.now} blocked={s.cryptoCheckout.blocked} />
        {s.now.quoteError && (
          <div className="text-sm">
            <bdi>
              {paymentNetworkLabel(
                s.now.quoteError.currency,
                s.now.capabilities.ok ? s.now.capabilities.data.paymentOptions : [],
              )}
            </bdi>
            <PreviewFailure error={s.now.quoteError.error} />
          </div>
        )}
        <RecoveryActions
          form={s.now}
          creating={s.creating}
          disabled={s.creating || !s.now.canResume || s.cryptoCheckout.active}
          onResume={p.onResumeNow}
        />
        {s.now.order && (
          <div className="mt-3 space-y-2">
            <PaymentProgress order={s.now.order} />
            {s.cryptoCheckout.returned && s.cryptoCheckout.active && (
              <PaymentReturnPrompt onDismiss={s.cryptoCheckout.finish} />
            )}
          </div>
        )}
      </div>
    </>
  );
}

function handleInputChange(
  s: ReturnType<typeof useTopupCheckout>,
  locale: string,
  { currentTarget, nativeEvent }: ChangeEvent<HTMLInputElement>,
) {
  const { value } = currentTarget;
  const deleting = nativeEvent instanceof InputEvent && nativeEvent.inputType.startsWith('delete');
  if (!deleting && hasExcessMoneyPrecision(value, locale)) {
    if (!s.custom) s.changeAmount('');
    return;
  }
  s.changeAmount(value);
}

function ReadyTopup(props: PaymentTopupPanelProps) {
  const accountScope = useAccountQueryScope();
  const locale = useLocale();
  const t = useTranslations('payments');
  const inputId = useId();
  const amountInput = useRef<HTMLInputElement>(null);

  const trigger = useRef<HTMLButtonElement>(null);
  const [initiator, setInitiator] = useState<PaymentMethod>('card');
  const [touched, setTouched] = useState(false);
  const [editing, setEditing] = useState(false);
  const [networkSelection, setNetworkSelection] = useState<object | null>(null);
  const [wechatOpen, setWechatOpen] = useState(false);
  const s = useTopupCheckout(props);
  const cryptoOpen = networkSelection === s.caps.nowVersion;
  function setCryptoOpen(open: boolean) {
    setNetworkSelection(open ? s.caps.nowVersion : null);
  }
  const view = deriveCheckoutView({
    s,
    accountEnabled: accountScope.enabled,
    touched,
    editing,
  });

  function payStripe(confirmedWeChat?: StripePreview) {
    let quoteChanged = false;
    const wechatPayment = confirmedWeChat && {
      quote: confirmedWeChat,
      onPreviewChanged() {
        quoteChanged = true;
        s.preview.wechat.requote();
      },
    };
    s.launch(
      async () => {
        await s.stripeCheckout.begin((tabOpen) => s.stripe.pay(tabOpen, wechatPayment));
      },
      () => {
        if (wechatPayment && !quoteChanged) setWechatOpen(false);
      },
    );
  }

  function payCrypto(payCurrency?: PayCurrency) {
    if (payCurrency ? !s.now.canSubmit : !s.now.canResume) return;
    const defaultCurr = s.caps.nowCapabilities.ok
      ? s.caps.nowCapabilities.data.defaultPayCurrency
      : null;
    const quote = payCurrency === defaultCurr ? s.preview.nowpayments : null;
    s.launch(async () => {
      await s.cryptoCheckout.begin(async (available) => {
        const order = payCurrency
          ? await s.now.submit(payCurrency, quote, available)
          : await s.now.resume(available);
        return order ? trustedCheckoutUrl(order) : null;
      });
    });
  }

  function startCheckout(method: PaymentMethod, button: HTMLButtonElement) {
    if (s.creating || view.identityError) return;
    trigger.current = button;
    setInitiator(method);
    if (method === 'crypto') setCryptoOpen(true);
    else if (method === 'wechat') setWechatOpen(true);
    else payStripe();
  }

  const payable = view.crypto.quote?.payUsdCents ?? s.cents;
  const formattedAmount = payable ? formatPaymentAmount(payable, locale, 'usd') : '-';

  return (
    <div className="@container/topup min-w-0 space-y-4">
      <TopupReadErrors now={s.now} stripe={s.stripe} />
      {view.previewDenial && <PaymentError error={view.previewDenial} />}
      {!view.identityError && (
        <div className="grid min-w-0 items-start gap-4 @min-[44rem]/topup:grid-cols-[minmax(0,1.2fr)_minmax(20rem,1fr)] @min-[60rem]/topup:gap-5 @min-[70rem]/topup:grid-cols-[minmax(0,1.45fr)_minmax(28rem,1fr)]">
          <Card className="@container/amount rounded-2xl border border-border p-4 shadow-xs sm:p-6">
            <h2 className="font-heading text-base font-semibold tracking-tight text-foreground">
              {t('presets')}
            </h2>
            <TopupFormBody
              s={s}
              view={view}
              inputId={inputId}
              amountInput={amountInput}
              onSelectPreset={(preset) => {
                setTouched(false);
                s.changeAmount(preset, false);
              }}
              onInputChange={(event) => handleInputChange(s, locale, event)}
              onFocus={() => setEditing(true)}
              onBlur={() => {
                setEditing(false);
                setTouched(true);
              }}
              onResumeNow={() => {
                setInitiator('crypto');
                payCrypto();
              }}
            />
          </Card>
          {view.hasAmount && (
            <Card className="rounded-2xl border border-border p-4 shadow-xs sm:p-6">
              <PaymentMethodList
                view={view}
                assets={
                  s.now.capabilities.ok
                    ? s.now.capabilities.data.paymentOptions.map((option) => option.asset)
                    : []
                }
                opening={s.creating ? initiator : null}
                cryptoOpen={cryptoOpen}
                wechatOpen={wechatOpen}
                onPay={startCheckout}
              />
            </Card>
          )}
        </div>
      )}
      <CheckoutDialogs
        state={s}
        wechatOpen={wechatOpen}
        cryptoOpen={cryptoOpen}
        identityError={view.identityError}
        stripeEnabled={view.stripeEnabled}
        formattedAmount={formattedAmount}
        trigger={trigger}
        amountInput={amountInput}
        onWeChatDismiss={() => setWechatOpen(false)}
        onWeChatConfirm={(quote) => payStripe(quote)}
        onQuoteConfirm={() =>
          s.launch(() =>
            s.stripeCheckout.begin((tabOpen) => Promise.resolve(s.stripe.confirmReview(tabOpen))),
          )
        }
        onCryptoOpenChange={setCryptoOpen}
        onCryptoPay={payCrypto}
      />
    </div>
  );
}
