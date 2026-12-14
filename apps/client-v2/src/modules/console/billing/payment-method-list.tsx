'use client';

import { useId } from 'react';
import { ArrowUpRight, ChevronRight, LockKeyhole } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Spinner } from '../../../components/ui/spinner';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { formatQuoteCredits } from '../../../lib/credits';
import { useConsolePageMessages } from '../index';
import type { PaymentOption } from './payment-contract';
import { formatPaymentAmount } from './payment-values';
import { TopupAmountErrorText } from './topup-amount-error';
import type { deriveCheckoutView, MethodState } from './use-topup-checkout';

type View = ReturnType<typeof deriveCheckoutView>;
export type PaymentMethod = 'card' | 'wechat' | 'alipay' | 'google' | 'apple' | 'crypto' | 'paypal';
type Mark =
  | 'visa'
  | 'mastercard'
  | 'wechat-pay'
  | 'alipay'
  | 'google-pay'
  | 'apple-pay'
  | 'usdt'
  | 'usdc'
  | 'paypal';
interface Entry {
  id: PaymentMethod;
  title: string;
  marks: Mark[];
  state: MethodState;
  expanded?: boolean;
}
type StartPayment = (id: PaymentMethod, trigger: HTMLButtonElement) => void;
interface MethodProps {
  view: View;
  assets: PaymentOption['asset'][];
  opening: PaymentMethod | null;
  cryptoOpen: boolean;
  wechatOpen: boolean;
  onPay: StartPayment;
}

function useEntries({ view, assets, cryptoOpen, wechatOpen }: MethodProps) {
  const billing = useTranslations('billing');
  const copy = useConsolePageMessages().billing;
  const { stripe, stripeMethods } = view;
  const enabled = (
    key: 'card' | 'wechat_pay' | 'alipay' | 'google_pay' | 'apple_pay' | 'paypal',
  ) => (stripeMethods ? stripeMethods[key] : true);
  const entries: Entry[] = [];
  if (view.stripeEnabled) {
    if (enabled('card')) {
      entries.push({
        id: 'card',
        title: 'Stripe (Visa, Mastercard)',
        marks: ['visa', 'mastercard'],
        state: stripe,
      });
    }
    if (enabled('wechat_pay')) {
      entries.push({
        id: 'wechat',
        title: `Stripe (${copy.methodWeChatTitle})`,
        marks: ['wechat-pay'],
        state: view.wechat,
        expanded: wechatOpen,
      });
    }
    if (enabled('alipay')) {
      entries.push({
        id: 'alipay',
        title: `Stripe (${billing('methods.alipay')})`,
        marks: ['alipay'],
        state: stripe,
      });
    }
    if (enabled('google_pay')) {
      entries.push({ id: 'google', title: 'Google Pay', marks: ['google-pay'], state: stripe });
    }
    if (enabled('apple_pay')) {
      entries.push({ id: 'apple', title: 'Apple Pay', marks: ['apple-pay'], state: stripe });
    }
  }
  if (view.cryptoEnabled) {
    const coins = [...new Set(assets)];
    entries.push({
      id: 'crypto',
      title: [copy.methodCryptoTitle, ...coins].join(' · '),
      marks: coins.map((coin) => (coin === 'USDT' ? 'usdt' : 'usdc')),
      state: view.crypto,
      expanded: cryptoOpen,
    });
  }
  if (view.stripeEnabled && enabled('paypal'))
    entries.push({ id: 'paypal', title: 'PayPal', marks: ['paypal'], state: stripe });
  return entries;
}

export function PaymentMethodList(props: MethodProps) {
  const methods = useEntries(props);
  const billing = useTranslations('billing');
  const payments = useTranslations('payments');
  const copy = useConsolePageMessages().billing;
  const { stripeEnabled, stripe, crypto, wechat } = props.view;
  const gross =
    crypto.quote?.creditBasis === 'net_settlement' && crypto.quote.estimatedNetCredits === null;
  const stripeQuote = stripe.quote ?? wechat.quote;
  const titleId = useId();
  return (
    <>
      <h2
        id={titleId}
        className="font-heading text-base font-semibold tracking-tight text-foreground"
      >
        {billing('paymentMethod')}
      </h2>
      <div role="group" aria-labelledby={titleId} className="mt-5 grid gap-2">
        {methods.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground" role="status">
            {billing('live.checkoutUnavailableDescription')}
          </p>
        )}
        {methods.map((method) => (
          <PaymentRow
            key={method.id}
            entry={method}
            busy={props.opening === method.id}
            onPay={props.onPay}
          />
        ))}
      </div>
      <div className="mt-3 space-y-1 text-xs leading-5 text-on-surface-variant empty:hidden">
        {stripeEnabled && <p>{copy.stripeCheckoutHint}</p>}
        {stripeQuote && (
          <p>
            {payments(
              stripeQuote.promotionCodesEnabled ? 'previewPromotion' : 'previewFinalAmount',
            )}
          </p>
        )}
        {gross && <p>{payments('previewNetUnknown')}</p>}
      </div>
    </>
  );
}

function PaymentRow({ entry, busy, onPay }: { entry: Entry; busy: boolean; onPay: StartPayment }) {
  const { state, expanded, marks, title, id } = entry;
  const t = useTranslations('payments');
  const description = useId();
  const loading = busy || state.loading;
  const actionIcon = expanded === undefined ? ArrowUpRight : ChevronRight;
  const Icon = state.disabled ? LockKeyhole : actionIcon;
  return (
    <Button
      variant="ghost"
      aria-label={title}
      aria-describedby={description}
      aria-busy={loading}
      aria-expanded={expanded}
      aria-haspopup={expanded === undefined ? undefined : 'dialog'}
      disabled={state.disabled}
      onClick={(event) => onPay(id, event.currentTarget)}
      className="group flex min-h-16 w-full min-w-0 justify-start gap-2.5 rounded-xl border-border bg-card px-3 py-2 text-start shadow-none transition-colors not-data-disabled:hover:border-brand-secondary/55 not-data-disabled:hover:bg-brand-secondary/5 focus-visible:ring-2 focus-visible:ring-brand-secondary active:scale-100 data-disabled:cursor-not-allowed data-disabled:bg-surface-low/70 data-disabled:opacity-100 sm:gap-3 sm:px-3.5"
    >
      <span
        dir="ltr"
        aria-hidden
        className="flex h-9 w-16 shrink-0 items-center justify-center gap-0.5 overflow-hidden rounded-lg border border-black/10 bg-white px-1 group-data-disabled:opacity-70 group-data-disabled:grayscale"
      >
        {marks.map((mark) => (
          <img
            key={mark}
            src={`/assets/payment-methods/${mark}.svg`}
            alt=""
            width={marks.length === 1 ? 48 : 26}
            height={24}
            className={
              id === 'apple' || id === 'google'
                ? 'h-8 object-contain'
                : 'h-6 min-w-0 object-contain'
            }
          />
        ))}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
        <bdi className="self-start text-sm leading-5 font-semibold text-foreground group-data-disabled:text-on-surface-variant">
          {title}
        </bdi>
        <span
          id={description}
          className="flex flex-wrap items-baseline gap-x-3 text-xs leading-4 font-normal text-on-surface-variant tabular-nums"
        >
          {loading ? (
            <span
              aria-hidden
              className="my-1 block h-2 w-3/5 rounded bg-surface-container motion-safe:animate-pulse"
            />
          ) : (
            <MethodQuote entry={entry} />
          )}
        </span>
      </span>
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-low text-on-surface-variant group-enabled:group-hover:bg-brand-secondary/10 group-enabled:group-hover:text-brand-secondary group-data-disabled:bg-transparent">
        {loading ? (
          <Spinner aria-label={t(busy ? 'paying' : 'previewLoading')} className="size-4" />
        ) : (
          <Icon aria-hidden className="size-4 rtl:-scale-x-100" />
        )}
      </span>
    </Button>
  );
}

function MethodQuote({ entry }: { entry: Entry }) {
  const { quote, limit, unavailable } = entry.state;
  const t = useTranslations('payments');
  const billing = useTranslations('billing');
  const locale = useLocale();
  if (limit && entry.id === 'crypto') return <TopupAmountErrorText error={limit} />;
  if (!quote) return unavailable ? t('previewUnavailable') : '-';
  const gross = quote.creditBasis === 'net_settlement' && quote.estimatedNetCredits === null;
  const raw = quote.estimatedNetCredits ?? quote.expectedCredits;
  const compact = raw.includes('.') ? raw.replace(/0+$/, '').replace(/\.$/, '') : raw;
  const credits = formatQuoteCredits(compact, locale);
  const amount = formatPaymentAmount(quote.payUsdCents, locale, 'usd');
  const amountLabel = entry.id === 'wechat' ? t('amount') : t('quote');
  return (
    <>
      <span>
        {amountLabel} <bdi>{amount}</bdi>
      </span>
      <span>{t(gross ? 'previewGrossCredits' : 'previewCredits', { credits })}</span>
      {quote.feeUsdCents !== null && (
        <span>
          {billing('fees')} <bdi>{formatPaymentAmount(quote.feeUsdCents, locale, 'usd')}</bdi>
        </span>
      )}
    </>
  );
}
