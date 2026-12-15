'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Tabs } from '@base-ui/react/tabs';
import { formatMicroUsd } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { type BillingTab, billingTabs, resolveBillingTab } from './billing-tabs';
import { InvoicePanel, type InvoiceRow, type SubmitInvoiceAction } from './invoice-panel';
import { LedgerTable } from './ledger-table';
import { CreationReturnLink } from '../../playground/creation-continuation';
import { useConsoleAccount } from '../account';
import { useConsolePageMessages, ConsolePageHeading } from '../index';
import type { PaymentCapabilitiesInitial, StripeCapabilitiesInitial } from './capability-query';
import { RechargeOrdersPage } from './recharge-orders-page';
import type { TopupOrdersInitial } from './order-query';
import type { PaymentActions } from './payment-contract';
import { PaymentTopupPanel } from './payment-topup-panel';
import { stripeAttemptScope } from './stripe-attempt-storage';
import type { StripeActions } from './stripe-contract';
import { StripeReturnReceipt } from './stripe-return-receipt';
import { useStripeHistoryReview } from './use-stripe-history-review';
import type { WalletLedgerEntry } from './wallet-contract';
import { WalletPage, type WalletPageProps } from './wallet-page';

export function BillingPage({
  wallet,
  capabilities,
  actions,
  stripeCapabilities,
  stripeActions,
  orders,
  ledger = [],
  invoices = [],
  onRequestInvoice,
  initialTab = 'topup',
}: {
  wallet: WalletPageProps['initial'];
  capabilities: PaymentCapabilitiesInitial;
  actions: Pick<PaymentActions, 'create'>;
  stripeCapabilities: StripeCapabilitiesInitial;
  stripeActions: Pick<StripeActions, 'create'>;
  orders?: TopupOrdersInitial;
  initialTab?: BillingTab;
  ledger?: readonly WalletLedgerEntry[];
  invoices?: readonly InvoiceRow[];
  onRequestInvoice?: SubmitInvoiceAction;
}) {
  const scope = stripeAttemptScope(useConsoleAccount());
  const t = useTranslations('console');
  const billing = useTranslations('billing.live');
  const analytics = useTranslations('analytics.core');
  const locale = useLocale();
  const { billing: copy, tools } = useConsolePageMessages();
  const tabs: Record<BillingTab, string> = {
    topup: t('billing'),
    orders: t('recharges'),
    ledger: billing('ledgerTitle'),
    invoices: tools.invoices,
  };
  const pendingAttempt = useStripeHistoryReview(scope);
  const search = useSearchParams();
  const [localTab, setLocalTab] = useState(initialTab);
  const tab = search ? resolveBillingTab(search.get('tab')) : localTab;

  function changeTab(raw: unknown) {
    const value = resolveBillingTab(raw);
    const url = new URL(window.location.href);
    if (value !== 'topup') url.searchParams.set('tab', value);
    else url.searchParams.delete('tab');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    if (!search) setLocalTab(value);
  }

  return (
    <div className="space-y-5">
      <CreationReturnLink />
      <ConsolePageHeading title={billing('walletTitle')}>
        <Button
          variant="ghost"
          size="sm"
          className="text-brand-secondary"
          onClick={() => changeTab('invoices')}
        >
          {copy.requestInvoice}
        </Button>
      </ConsolePageHeading>
      <WalletPage
        initial={wallet}
        hideHeading
        refreshOnFocus
        formatSubtitle={(balance) =>
          analytics('usdEquivalent', { amount: formatMicroUsd(balance.balanceMicro, locale) })
        }
      />
      <StripeReturnReceipt key={scope} scope={scope} showDetails={tab === 'orders'} />
      <Tabs.Root value={tab} onValueChange={changeTab} className="space-y-4">
        <Tabs.List
          aria-label={copy.title}
          className="flex flex-wrap gap-x-3 border-b border-border sm:gap-x-5"
        >
          {billingTabs.map((value) => (
            <Tabs.Tab
              key={value}
              value={value}
              className="-mb-px border-b-2 border-transparent px-0.5 py-2.5 text-[13px] font-medium sm:px-1 sm:text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-active:border-brand-secondary data-active:text-brand-secondary"
            >
              {tabs[value]}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        <Tabs.Panel keepMounted value="topup">
          <PaymentTopupPanel
            key={scope}
            capabilities={capabilities}
            actions={actions}
            stripeCapabilities={stripeCapabilities}
            stripeActions={stripeActions}
            scope={scope}
          />
        </Tabs.Panel>
        <Tabs.Panel keepMounted value="orders">
          <RechargeOrdersPage
            display="tab"
            key={pendingAttempt}
            initial={pendingAttempt ? undefined : orders}
            refreshOnMount={Boolean(pendingAttempt)}
          />
        </Tabs.Panel>
        <Tabs.Panel value="ledger">
          <Card className="overflow-hidden rounded-2xl border shadow-xs">
            <LedgerTable items={ledger} tools />
          </Card>
        </Tabs.Panel>
        <Tabs.Panel value="invoices" keepMounted>
          <InvoicePanel key={scope} invoices={invoices} onRequestInvoice={onRequestInvoice} />
        </Tabs.Panel>
      </Tabs.Root>
    </div>
  );
}
