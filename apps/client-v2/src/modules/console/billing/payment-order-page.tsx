'use client';

import { useEffect, useRef, useState } from 'react';
import { RefreshButton } from '../../../components/ui/refresh-button';
import { ButtonLink } from '../../../components/ui/button-link';
import { Card } from '../../../components/ui/card';
import { useTranslations } from '../../../lib/i18n';
import { type AuthResult, type AuthError } from '../../auth';
import { ConsolePageHeading, ConsoleResourceError } from '../index';
import type { PaymentOrder } from './payment-contract';
import { useWalletQuery, type WalletInitial } from './query';
import { invalidateWallet } from './cache';
import { useAccountQueryScope } from '../../../lib/query';
import { PaymentOrderDetails } from './payment-order-details';
import { PaymentError } from './payment-error';
import { WalletBalanceBar } from './wallet-balance-bar';
import { usePaymentCapabilities, type PaymentCapabilitiesInitial } from './capability-query';
import {
  usePaymentOrderQuery,
  invalidateTopupOrders,
  type PaymentOrderInitial,
} from './order-query';
import { PaymentReturnPrompt } from './payment-return-prompt';
import { isPendingOrder } from './payment-values';
import { PaymentWindow } from './payment-window';

export function PaymentOrderPage({
  id,
  initial,
  initialWallet,
  returned = false,
  capabilities,
}: {
  id: string;
  initial: PaymentOrderInitial;
  initialWallet: WalletInitial;
  returned?: boolean;
  capabilities?: PaymentCapabilitiesInitial;
}) {
  const t = useTranslations('payments');
  const capability = usePaymentCapabilities(capabilities);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const query = usePaymentOrderQuery(id, initial);
  const result = orderResult(query.data, query.error);
  const [expiredWindow, setExpiredWindow] = useState<string | null>(null);
  const windowKey = paymentWindowKey(result);
  const order = { ...query, result, pending: query.isFetching };
  const confirmedCredit =
    order.result.ok &&
    (order.result.data.state === 'paid' ||
      (order.result.data.creditedCredits !== undefined && order.result.data.creditMicro !== '0'))
      ? order.result.data.creditMicro
      : null;

  return (
    <div className="space-y-6" aria-busy={order.pending}>
      <ConsolePageHeading title={t('orderDetails')} description="NOWPayments">
        <ButtonLink href="/console/billing" variant="outline">
          {t('back')}
        </ButtonLink>
        <ButtonLink href="/console/billing?tab=orders" variant="outline">
          {t('orders')}
        </ButtonLink>
        <RefreshButton
          ref={refreshButton}
          variant="outline"
          pending={order.pending}
          onClick={() => void order.refresh()}
        >
          {t('refresh')}
        </RefreshButton>
      </ConsolePageHeading>
      {order.result.ok && (
        <PaymentWindow
          order={order.result.data}
          onExpire={() => {
            setExpiredWindow(windowKey);
            void order.refresh();
          }}
        />
      )}
      {order.result.ok && order.error && <PaymentError error={order.error} />}
      <OrderReturn returned={returned} result={order.result} />
      <OrderWalletBalance initial={initialWallet} confirmedCredit={confirmedCredit} />
      <Card className="space-y-5 p-5 sm:p-6">
        {order.result.ok ? (
          <PaymentOrderDetails
            order={order.result.data}
            options={capability.data?.paymentOptions ?? []}
            expired={expiredWindow === windowKey}
          />
        ) : (
          <PaymentError error={order.result.error} />
        )}
        {order.result.ok && ['creating', 'unknown', 'open'].includes(order.result.data.state) && (
          <p className="text-xs leading-5 text-muted-foreground">
            {t(order.automatic ? 'pendingNotice' : 'manualNotice')}
          </p>
        )}
        <p className="text-xs leading-5 text-muted-foreground">{t('orderNotice')}</p>
      </Card>
    </div>
  );
}

function OrderReturn({
  returned,
  result,
}: {
  returned: boolean;
  result: AuthResult<PaymentOrder>;
}) {
  if (!returned || !result.ok || !isPendingOrder(result.data)) return null;
  return <PaymentReturnPrompt />;
}

function OrderWalletBalance({
  initial,
  confirmedCredit,
}: {
  initial: WalletInitial;
  confirmedCredit: string | null;
}) {
  const wallet = useWalletQuery(initial);
  const scope = useAccountQueryScope();
  useEffect(() => {
    if (confirmedCredit !== null) {
      void invalidateWallet(scope);
      void invalidateTopupOrders(scope);
    }
  }, [confirmedCredit, scope]);
  return (
    <>
      {wallet.data && <WalletBalanceBar wallet={wallet.data} />}
      {wallet.error && (
        <ConsoleResourceError error={wallet.error} onRetry={() => void wallet.refresh()} />
      )}
    </>
  );
}

function orderResult(
  data: PaymentOrder | undefined,
  error: AuthError | null,
): AuthResult<PaymentOrder> {
  return data ? { ok: true, data } : { ok: false, error: error ?? { kind: 'network' } };
}

function paymentWindowKey(result: AuthResult<PaymentOrder>) {
  return result.ok ? `${result.data.id}:${result.data.expiresAt}` : null;
}
