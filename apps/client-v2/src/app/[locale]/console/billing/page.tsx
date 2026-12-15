import { ConsoleAuthBoundary } from '../console-auth-boundary';
import { readNextAuthSnapshot } from '../../../../modules/auth/server';
import { BillingPage, resolveBillingTab } from '../../../../modules/console/billing';
import {
  readInvoices,
  readLedger,
  readWallet,
  readPaymentCapabilities,
  readStripeCapabilities,
  readTopupOrders,
} from '../../../../modules/console/billing/server';
import {
  createPaymentOrder,
  createStripeCheckout,
  requestInvoiceAction,
} from '../../../_actions/payments';

export default async function Page({
  searchParams,
}: {
  searchParams?: Promise<{ tab?: string | string[] }>;
} = {}) {
  const snapshot = await readNextAuthSnapshot();
  if (snapshot.status !== 'authenticated')
    return <ConsoleAuthBoundary recoveryKey={crypto.randomUUID()} />;
  const owner = { id: snapshot.session.user.id, issuer: snapshot.session.user.issuer };
  const params = searchParams ? await searchParams : undefined;
  const rawTab = Array.isArray(params?.tab) ? params.tab[0] : params?.tab;
  const initialTab = resolveBillingTab(rawTab);
  const [wallet, capabilities, stripeCapabilities, orders, ledger, invoices] = await Promise.all([
    readWallet(owner),
    readPaymentCapabilities(owner),
    readStripeCapabilities(owner),
    readTopupOrders(owner, { page: 1, size: 20 }),
    readLedger(owner, { page: 1, size: 50 }),
    readInvoices(owner),
  ]);
  return (
    <ConsoleAuthBoundary ownerId={owner.id} ownerIssuer={owner.issuer}>
      <BillingPage
        wallet={wallet}
        capabilities={capabilities}
        actions={{
          create: createPaymentOrder.bind(null, owner),
        }}
        stripeCapabilities={stripeCapabilities}
        stripeActions={{
          create: createStripeCheckout.bind(null, owner),
        }}
        orders={orders ?? undefined}
        ledger={ledger.result.ok ? ledger.result.data.items : []}
        invoices={invoices.ok ? invoices.data : []}
        onRequestInvoice={requestInvoiceAction.bind(null, owner)}
        initialTab={initialTab}
      />
    </ConsoleAuthBoundary>
  );
}
