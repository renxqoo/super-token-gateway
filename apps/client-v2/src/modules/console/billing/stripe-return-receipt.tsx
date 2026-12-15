'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { RefreshButton } from '../../../components/ui/refresh-button';
import { useTranslations } from '../../../lib/i18n';
import { useAccountQueryScope } from '../../../lib/query';
import { CreditAmount } from '../index';
import { isPaymentIdentityError, PaymentError } from './payment-error';
import { invalidateWallet } from './cache';
import { subscribeStripeAttemptResult } from './stripe-attempt-events';
import { StripeQuoteSummary } from './stripe-quote-review';
import {
  readStripeReceipt,
  readStripeTradeNo,
  saveStripeAttempt,
  stripeAttemptScope,
} from './stripe-attempt-storage';
import type { StripeOrder } from './stripe-contract';
import { useStripeReturnQuery } from './stripe-return-query';
import { StripeQueryError } from './stripe-ui-error';

export function StripeReturnReceipt({
  scope,
  showDetails,
}: {
  scope: string;
  showDetails: boolean;
}) {
  const account = useAccountQueryScope();
  const [receipt, setReceipt] = useState<ReturnType<typeof readStripeReceipt>>(null);
  useEffect(() => {
    const sync = () => {
      if (!document.hidden) setReceipt(readStripeReceipt(scope));
    };
    sync();
    const unsubscribe = subscribeStripeAttemptResult((changedScope) => {
      if (changedScope !== scope) return;
      const next = readStripeReceipt(scope);
      setReceipt((prior) => (prior?.tradeNo === next?.tradeNo ? next : null));
    });
    window.addEventListener('focus', sync);
    window.addEventListener('pageshow', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', sync);
      window.removeEventListener('pageshow', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [scope]);
  if (!receipt || !account.enabled || !account.owner || stripeAttemptScope(account.owner) !== scope)
    return null;
  function dismiss() {
    if (readStripeTradeNo(scope) === receipt?.tradeNo) saveStripeAttempt(scope, false);
    setReceipt(readStripeReceipt(scope));
  }
  return (
    <StripeOrderReceipt
      key={receipt.tradeNo}
      receipt={receipt}
      showDetails={showDetails}
      onDismiss={dismiss}
    />
  );
}

function StripeOrderReceipt({
  receipt,
  showDetails,
  onDismiss,
}: {
  receipt: NonNullable<ReturnType<typeof readStripeReceipt>>;
  showDetails: boolean;
  onDismiss: () => void;
}) {
  const { tradeNo, quote } = receipt;
  const scope = useAccountQueryScope();
  const query = useStripeReturnQuery(tradeNo);
  const t = useTranslations('payments');
  const order = query.data;
  const creditMicro = order?.status === 'success' ? order.creditMicro : null;
  const refreshed = useRef(false);
  useEffect(() => {
    if (creditMicro === null || refreshed.current) return;
    refreshed.current = true;
    void invalidateWallet(scope);
  }, [scope, creditMicro]);
  if (!showDetails) return null;
  if (query.error && (isPaymentIdentityError(query.error) || query.error.httpStatus === 404))
    return <PaymentError error={query.error} />;
  const status = receiptStatus(order);

  return (
    <Card
      role="region"
      className="flex flex-wrap items-center justify-between gap-4 p-5"
      aria-label={t('orderDetails')}
    >
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium">
          {t('id')} <bdi className="break-all font-code">{tradeNo}</bdi>
        </p>
        {quote && (
          <p className="text-sm">
            <StripeQuoteSummary quote={quote} />
          </p>
        )}
        <p role="status" className="text-sm text-muted-foreground">
          {t(status.message)}
          {status.message === 'statuses.finished' && (
            <>
              {' '}
              · {t('credits')} · {'-'}
            </>
          )}
          {creditMicro !== null && (
            <>
              {' '}
              · <CreditAmount micro={creditMicro} />
            </>
          )}
        </p>
        {query.error && <StripeQueryError error={query.error} />}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {status.canRefresh && (
          <RefreshButton
            variant="outline"
            pending={query.isFetching}
            onClick={() => void query.refresh()}
          >
            {t('refresh')}
          </RefreshButton>
        )}
        <Button variant="ghost" onClick={onDismiss}>
          {t('later')}
        </Button>
      </div>
    </Card>
  );
}

function receiptStatus(order: StripeOrder | null | undefined) {
  if (order?.status === 'success') {
    const credited = order.creditMicro !== null;
    return {
      message: credited ? 'states.paid' : 'statuses.finished',
      canRefresh: !credited,
    } as const;
  }
  if (order?.status === 'expired' || order?.status === 'failed')
    return { message: `states.${order.status}`, canRefresh: false } as const;
  return { message: 'returnPending', canRefresh: true } as const;
}
