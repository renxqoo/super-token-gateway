import { ConsoleAuthBoundary } from '../../console-auth-boundary';
import { readNextAuthSnapshot } from '../../../../../modules/auth/server';
import { PaymentOrderPage } from '../../../../../modules/console/billing';
import {
  readWallet,
  readPaymentCapabilities,
  readPaymentOrder,
} from '../../../../../modules/console/billing/server';

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ orderId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const snapshot = await readNextAuthSnapshot();
  if (snapshot.status !== 'authenticated')
    return <ConsoleAuthBoundary recoveryKey={crypto.randomUUID()} />;
  const { orderId } = await params;
  const returned = (await searchParams).returned === '1';
  const owner = { id: snapshot.session.user.id, issuer: snapshot.session.user.issuer };
  const [order, wallet, capabilities] = await Promise.all([
    readPaymentOrder(owner, orderId),
    readWallet(owner),
    readPaymentCapabilities(owner),
  ]);
  return (
    <ConsoleAuthBoundary key={crypto.randomUUID()} ownerId={owner.id} ownerIssuer={owner.issuer}>
      <PaymentOrderPage
        id={orderId}
        initial={order}
        initialWallet={wallet}
        returned={returned}
        capabilities={capabilities}
      />
    </ConsoleAuthBoundary>
  );
}
